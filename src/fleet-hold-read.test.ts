/**
 * A11-831: the unauthenticated hold read. `fetch` is injected, so nothing here reaches a network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { readFleetGatedIssuesWithoutCredential } from "./fleet-hold-read.ts";

/** A fetch that answers once, recording the request. */
function answering(body: unknown, { status = 200, headers = {} }: { status?: number; headers?: Record<string, string>; } = {}) {
  const requests: { url: string; init: RequestInit; }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const read = (fetchImpl: typeof fetch) => readFleetGatedIssuesWithoutCredential("a11ign/a11ign", { fetchImpl });

test("one request, with no credential, for the open fleet-gated rows under a timeout", async () => {
  const { fetchImpl, requests } = answering([{ number: 1, body: "Fleet-hold-until: 2099-01-01T00:00:00Z", title: "x" }]);
  assert.deepEqual(await read(fetchImpl), [{ number: 1, body: "Fleet-hold-until: 2099-01-01T00:00:00Z" }]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.github.com/repos/a11ign/a11ign/issues?state=open&labels=fleet-gated&per_page=100");
  assert.ok(!Object.keys(requests[0].init.headers ?? {}).includes("authorization"));
});

test("the request is abandoned after 20 s", async () => {
  const original = AbortSignal.timeout;
  const asked: number[] = [];
  AbortSignal.timeout = (ms: number) => { asked.push(ms); return original.call(AbortSignal, ms); };
  try {
    await read(answering([]).fetchImpl);
  } finally { AbortSignal.timeout = original; }
  assert.deepEqual(asked, [20_000]);
});

test("pull requests are left out, as gh issue list leaves them out, and a null body reads as empty", async () => {
  const { fetchImpl } = answering([{ number: 1, body: null }, { number: 2, body: "a PR", pull_request: {} }]);
  assert.deepEqual(await read(fetchImpl), [{ number: 1, body: "" }]);
});

test("a non-200 answer refuses with its status", async () => {
  const { fetchImpl } = answering({ message: "Server Error" }, { status: 502 });
  await assert.rejects(read(fetchImpl), /HTTP 502$/);
});

test("a used-up rate limit names when it resets", async () => {
  const reset = Date.parse("2026-12-22T11:00:00Z") / 1000;
  const { fetchImpl } = answering({}, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } });
  await assert.rejects(read(fetchImpl), /HTTP 403: the unauthenticated rate limit of this address is used up until 2026-12-22T11:00:00\.000Z/);
});

test("a timeout, a dead network and a body that is not JSON each refuse and name the cause", async () => {
  const timedOut = (async () => { throw new DOMException("aborted", "TimeoutError"); }) as typeof fetch;
  await assert.rejects(read(timedOut), /did not answer inside 20 s/);
  const offline = (async () => { throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }); }) as typeof fetch;
  await assert.rejects(read(offline), /fetch failed \(ENOTFOUND\)/);
  await assert.rejects(read(answering("<html>").fetchImpl), /unauthenticated read of the fleet-gated rows: Unexpected token/);
});

test("an answer that is not a list of issues refuses, never reading as no hold", async () => {
  await assert.rejects(read(answering({ message: "Not Found" }).fetchImpl), /the answer is not a list/);
  await assert.rejects(read(answering([{ body: "no number" }]).fetchImpl), /an entry that is not an issue/);
});

test("a next page refuses: a cut list could hide a hold", async () => {
  const { fetchImpl } = answering([], { headers: { link: '<https://api.github.com/x?page=2>; rel="next"' } });
  await assert.rejects(read(fetchImpl), /more than 100 fleet-gated rows/);
});
