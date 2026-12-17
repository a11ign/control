/**
 * A BUSY BOX IS NOT A FAILED CAPTURE (A11-651): a 429 re-queues the page, a timeout before the hard deadline is retried once the box is idle, and a box that
 * refuses or times out twice in a row leaves the job with its pages moved. The replay at the end is the shape of fleet job fj-20261217T081434Z-331513.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { PAGES, harness } from "./runner.fixture.ts";
import { outcomeOf } from "./runner.ts";
import { renderView, viewJob } from "./view.ts";
import type { CaptureResult } from "./runner.ts";
import type { CaptureEntry } from "./types.ts";

const MORE = [...PAGES, "https://x.test/e", "https://x.test/f", "https://x.test/g", "https://x.test/h"];
const busy: CaptureResult = { status: 429, json: { error: "a capture is already in progress" } };
const ok: CaptureResult = { status: 200, json: {} };
const timeout = (message: string, code = "ETIMEDOUT") => Object.assign(new Error(message), { code });
const records = (t: ReturnType<typeof harness>, id: string): string[] => readdirSync(t.store.resultsDir(id)).filter((f) => f !== "manifest.json");

test("outcomeOf: 2xx is done, 429 refused, a 5xx or no answer a box fault, another 4xx the page's; a timeout is timed-out only before the hard deadline", () => {
  assert.equal(outcomeOf(200), "done");
  assert.equal(outcomeOf(429), "refused");
  assert.equal(outcomeOf(503), "box-failed");
  assert.equal(outcomeOf(0), "box-failed");
  assert.equal(outcomeOf(400), "page-failed");
  assert.equal(outcomeOf(0, timeout("poll failed", "CAPTURE_LOST")), "timed-out");
  assert.equal(outcomeOf(0, timeout("poll timed out")), "timed-out");
  assert.equal(outcomeOf(0, timeout("the capture did not finish within 620s")), "box-failed");
  assert.equal(outcomeOf(0, timeout("refused", "ECONNREFUSED")), "box-failed");
});

test("a 429 writes no record and the page is captured on another box", async () => {
  let refused = false;
  const t = harness({ capture: async (box, body) => {
    if (box.name === "w2" && body.url === PAGES[0] && !refused) { refused = true; return busy; }
    return ok;
  } });
  const id = t.submit({ kind: "count", count: 2 });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  const first = state.captures.find((c) => c.page === PAGES[0])!;
  assert.equal(first.box, "w3", "it moved to the other box");
  assert.equal(first.status, "done");
  assert.equal(first.bounces?.length, 1);
  assert.equal(first.bounces![0]!.box, "w2");
  assert.match(first.bounces![0]!.reason, /refused: a capture is already in progress/);
  assert.equal(records(t, id).length, 4, "one record per page: the refusal wrote none");
  assert.ok(state.captures.every((c) => c.status === "done"), "nothing is in failedCaptures");
  t.done();
});

test("a transport rejection before the deadline re-queues the page after the box reports idle; the hard deadline is a failed record", async () => {
  let reads = 0;
  const events: string[] = [];
  let lostOnce = false;
  const t = harness({
    health: async () => { events.push("health"); return { busy: ++reads > 2, code: "c", environment: {}, policy: {} }; },
    capture: async (box, body) => {
      events.push(`capture ${box.name} ${body.url}`);
      if (body.url === PAGES[0] && !lostOnce) { lostOnce = true; throw timeout("poll timed out after 30000ms", "CAPTURE_LOST"); }
      if (body.url === PAGES[1]) throw timeout("the capture did not finish within 620s");
      return ok;
    },
  });
  const id = t.submit({ kind: "count", count: 2 });
  await t.drain();
  const state = t.state(id);
  const lost = state.captures.find((c) => c.page === PAGES[0])!;
  assert.equal(lost.status, "done", "the lost poll was retried");
  assert.equal(lost.box, "w3");
  assert.match(lost.bounces![0]!.reason, /timed out before the deadline/);
  const abandoned = state.captures.find((c) => c.page === PAGES[1])!;
  assert.equal(abandoned.status, "failed");
  assert.equal(abandoned.httpStatus, 0);
  assert.equal(abandoned.bounces, undefined, "the hard deadline is the abandonment, not a bounce");
  assert.ok(records(t, id).includes(abandoned.file));
  assert.ok(events.indexOf("health") < events.findIndex((e) => e.startsWith("capture w2 " + PAGES[2])), "w2 was asked for health before it was sent anything again");
  t.done();
});

test("two refusals in a row drop the box with its health reason, move its pages, and `fleet job status` names it", async () => {
  const t = harness({
    health: async (box) => ({ busy: false, reason: box.name === "w2" ? "low memory: 312 MB free" : undefined, code: "c", environment: {}, policy: {} }),
    capture: async (box) => box.name === "w2" ? busy : ok,
  });
  const id = t.submit({ kind: "count", count: 2 }, { pages: MORE });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done", state.reason ?? "");
  assert.deepEqual(state.dropped, [{ box: "w2", reason: "2 captures in a row were refused or timed out; health: low memory: 312 MB free" }]);
  assert.ok(state.captures.every((c) => c.box === "w3" && c.status === "done"), "every page ended on the healthy box");
  assert.equal(state.captures.flatMap((c) => c.bounces ?? []).length, 2);
  const request = t.store.readRequest(id);
  assert.ok(request?.ok);
  const status = renderView(viewJob({ request: (request as { value: Parameters<typeof viewJob>[0]["request"] }).value, state, cancelled: false, beat: null, now: Date.now() })).join("\n");
  assert.match(status, /dropped w2: 2 captures in a row were refused or timed out; health: low memory: 312 MB free/);
  assert.deepEqual(t.ledger.held(), {});
  t.done();
});

test("a success between refusals resets the count", async () => {
  let n = 0;
  const t = harness({ capture: async () => (++n % 2 === 0 ? ok : busy) });
  const id = t.submit({ kind: "count", count: 1 }, { pages: PAGES.slice(0, 2) });
  await t.drain();
  assert.deepEqual(t.state(id).dropped, []);
  assert.equal(t.state(id).state, "done");
  t.done();
});

test("a case job keeps a refused case on its box; two refusals move an untouched group whole, and a pinned group does not move", async () => {
  const spec = (id: string, group: string) => ({ id, url: `https://pages.test/${id}`, body: { task: id }, group });
  const t = harness({ capture: async (box) => box.name === "w2" ? busy : ok });
  const id = t.submit({ kind: "count", count: 2 }, { pages: [], cases: [spec("a.1", "a"), spec("a.2", "a"), spec("b.1", "b"), spec("p.1", "p")], groups: { p: { box: "w2" } } });
  await t.drain();
  const state = t.state(id);
  const by = (c: string): CaptureEntry => state.captures.find((e) => e.case === c)!;
  assert.equal(by("p.1").box, "w2", "the pinned group is never moved");
  assert.equal(by("p.1").status, "failed");
  assert.match(by("p.1").error ?? "", /pinned to w2/);
  assert.equal(by("a.1").box, by("a.2").box, "a group is never split");
  assert.ok(state.captures.filter((c) => c.group !== "p").every((c) => c.box === "w3" && c.status === "done"));
  assert.equal(state.dropped[0]?.box, "w2");
  t.done();
});

test("a box that leaves with no box left still fails its pages, and the job fails as before", async () => {
  const t = harness({ capture: async () => busy });
  const id = t.submit({ kind: "count", count: 2 }, { pages: MORE });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "failed");
  assert.match(state.reason ?? "", /no box was left to capture \d+ pages/);
  assert.equal(state.dropped.length, 2);
  assert.ok(state.captures.every((c) => c.status === "failed" && /left the fleet/.test(c.error ?? "")));
  t.done();
});

test("replay of fj-20261217T081434Z-331513: one box answers 429 to everything beside two healthy boxes; every page ends done and the sick box is dropped after 2", async () => {
  const asked: string[] = [];
  const t = harness({ capture: async (box) => { asked.push(box.name); return box.name === "w2" ? busy : ok; } });
  const id = t.submit({ kind: "count", count: 3 }, { pages: [...MORE, ...MORE.map((p) => `${p}2`)] });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done", state.reason ?? "");
  assert.ok(state.captures.every((c) => c.status === "done" && c.box !== "w2"));
  assert.equal(asked.filter((b) => b === "w2").length, 2, "the sick box was sent two pages, not its whole share");
  assert.deepEqual(state.dropped.map((d) => d.box), ["w2"]);
  assert.equal(records(t, id).length, 16, "no failed capture was recorded");
  t.done();
});

test("a refusal that comes back from a box the drift record already dropped moves the page on; it is never left pending", async () => {
  const drift: Record<string, string> = {};
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let turn!: () => void;
  const w3Gate = new Promise<void>((resolve) => { turn = resolve; });
  const t = harness({ drift: () => drift, capture: async (box, body) => {
    if (box.name === "w2" && body.url === PAGES[0]) { await gate; return busy; }
    if (box.name === "w3" && body.url === PAGES[1]) await w3Gate;
    return ok;
  } });
  const id = t.submit({ kind: "count", count: 2 });
  await t.runner.tick();
  await new Promise((resolve) => setTimeout(resolve, 20));
  drift.w2 = "off the manifest";
  turn();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(t.state(id).dropped.map((d) => d.box), ["w2"], "w2 was dropped while its capture was still in flight");
  release();
  await t.runner.settled();
  const state = t.state(id);
  assert.equal(state.state, "done", state.reason ?? "");
  assert.ok(state.captures.every((c) => c.status === "done"), JSON.stringify(state.captures.map((c) => [c.page, c.box, c.status])));
  t.done();
});
