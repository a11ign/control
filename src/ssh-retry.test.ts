import { test } from "node:test";
import assert from "node:assert/strict";
import { ControlPlaneUnread, OUTAGE_GRACE_MS, askAgain, isDroppedConnection, whySshFailed } from "./ssh-retry.ts";

const KEY_PATH = "/root/.ssh/a11y_pve_key";
const failure = (fields: Record<string, unknown>) => Object.assign(new Error(`Command failed: ssh -i ${KEY_PATH} root@plane`), fields);
const DROPPED = failure({ status: 255, stderr: "Warning: added\nConnection closed by 192.0.2.1 port 22\n" });

/** `askAgain` over a stopped clock that only `wait` moves; `fail` says which asks (from 1) throw, and with what. */
async function ask({ fail, until }: { fail: (ask: number) => unknown; until?: number }) {
  let asks = 0;
  let clock = 0;
  const said: string[] = [];
  const real = process.stderr.write;
  process.stderr.write = ((chunk: unknown) => { said.push(String(chunk)); return true; }) as typeof real;
  try {
    const answer = await askAgain(() => {
      const error = fail(++asks);
      if (error) throw error;
      return "answer";
    }, { until, now: () => clock, wait: async (ms) => { clock += ms; } });
    return { answer, error: undefined, asks, clock, said };
  } catch (error) {
    return { answer: undefined, error, asks, clock, said };
  } finally {
    process.stderr.write = real;
  }
}

test("A11-1072: a lost connection (255) and a timeout are asked again, 5 s apart", async () => {
  for (const dropped of [DROPPED, failure({ code: "ETIMEDOUT", status: null })]) {
    const { answer, asks, clock } = await ask({ fail: (n) => (n < 3 ? dropped : null) });
    assert.deepEqual({ answer, asks, clock }, { answer: "answer", asks: 3, clock: 10_000 });
  }
});

test("A11-1072: any other error is thrown after one ask", async () => {
  for (const other of [failure({ status: 1 }), failure({ code: "ENOENT" }), new Error("no key"), failure({ status: 127 })]) {
    const { error, asks } = await ask({ fail: () => other });
    assert.equal(error, other);
    assert.equal(asks, 1);
    assert.equal(isDroppedConnection(other), false);
  }
});

test("A11-1072: it gives up at the later of the caller's deadline and the grace after the first failure", async () => {
  assert.equal(OUTAGE_GRACE_MS, 120_000);
  for (const [until, givenUp] of [[undefined, 120_000], [1_000, 120_000], [600_000, 600_000]] as const) {
    const { error, clock } = await ask({ fail: () => DROPPED, until });
    assert.ok(error instanceof ControlPlaneUnread);
    assert.equal(error.since, 0);
    assert.equal(clock, givenUp, String(until));
  }
});

test("A11-1072: a stretch of failures prints one line when it starts and one when it ends, without the key's path", async () => {
  const { said } = await ask({ fail: (n) => (n < 5 ? DROPPED : null) });
  assert.equal(said.length, 2, said.join(""));
  assert.match(said[0]!, /did not answer \(Connection closed by 192\.0\.2\.1 port 22\); asking again every 5 s\n/);
  assert.match(said[1]!, /answers again/);
  assert.doesNotMatch(said.join(""), new RegExp(KEY_PATH));
  assert.deepEqual((await ask({ fail: () => null })).said, [], "nothing to say when nothing dropped");
});

test("A11-1072: with no stderr the reason is the status, never the command line", () => {
  assert.equal(whySshFailed(failure({ status: 255 })), "ssh to the control plane failed (255)");
  assert.equal(whySshFailed(failure({ code: "ETIMEDOUT" })), "ssh did not answer in time");
  assert.equal(whySshFailed(failure({ code: "ENOENT" })), "ssh to the control plane failed (ENOENT)");
  assert.equal(whySshFailed(failure({})), "ssh to the control plane failed (no status)");
});

test("A11-1072: with no clock given, the next ask waits on a real 5 s timer", async () => {
  const realTimeout = globalThis.setTimeout;
  const realWrite = process.stderr.write;
  const timers: (number | undefined)[] = [];
  // The timer fires at once, and what it was set to is kept: no test waits.
  globalThis.setTimeout = ((fire: () => void, ms?: number) => { timers.push(ms); queueMicrotask(fire); return 0; }) as unknown as typeof setTimeout;
  process.stderr.write = (() => true) as typeof realWrite;
  try {
    let asks = 0;
    assert.equal(await askAgain(() => {
      if (++asks === 1) throw DROPPED;
      return "answer";
    }), "answer");
    assert.deepEqual(timers, [5_000]);
  } finally {
    globalThis.setTimeout = realTimeout;
    process.stderr.write = realWrite;
  }
});
