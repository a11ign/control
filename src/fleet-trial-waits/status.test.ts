/**
 * WHAT `fleet:status` SAYS OF AN IDLE TRIAL BOX (A11-1092), through `fleetStatus` with its reads handed in. Beside the trial waits, not in `fleet-status.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fleetStatus, readTrialIdleLive } from "../fleet-status.ts";
import type { WorkerProbe } from "../fleet-status.ts";

const answering = (name: string): WorkerProbe => ({ name, url: `http://${name}:8765`, reachable: true, health: { ok: true, ready: true, busy: false } });

const idleStatusDeps = (records: number) => {
  const now = Date.UTC(2026, 11, 28, 15, 12);
  return {
    workers: () => [{ name: "a11y-worker-10", url: "http://a11y-worker-10:8765" }], probe: async (w: { name: string }) => answering(w.name),
    linkRead: () => new Map(), macRead: () => new Map(), switchRead: () => ({ lines: [] }) as never, sinceRead: () => ({ missing: true as const }),
    expected: () => ({ Windows: "1", Edge: "2", NVDA: "3", "Worker code": "4", Display: "1920x1080" }), now: () => now, ownerJobs: () => [{ state: "running", finishedAt: null }],
    trialsRead: () => ({ records: records ? [{ box: "a11y-worker-10", owner: "A11-1050", release: "r@1.0.0", code: "c", core: "c", startedAt: new Date(now - 60 * 60_000).toISOString() }] : [] }),
  };
};
const IDLE_BOX = { box: "a11y-worker-10", holder: "A11-1050", idleSince: "2026-12-28T14:30:00.000Z", waiting: ["A11-1046"], ask: "not told yet", askReason: null, keptUntil: null, keptReason: null };

test("A11-1092: fleetStatus says of an idle trial box since when, who waits and what was asked, and asks only when a box is on trial", async () => {
  const status = await fleetStatus({ ...idleStatusDeps(1), trialIdle: () => ({ boxes: [IDLE_BOX] }) });
  assert.match(status.trialLines[0]!, /; idle 42 min; A11-1046 waits for a box; A11-1050 not told yet$/);
  assert.equal(status.trials[0]!.idleSince, IDLE_BOX.idleSince);
  assert.equal(status.trialIdleUnread, null);
  let asked = 0;
  await fleetStatus({ ...idleStatusDeps(0), trialIdle: () => { asked += 1; return { boxes: [] }; } });
  assert.equal(asked, 0);
});

test("A11-1092: when the idle boxes cannot be told, the trial lines stand and one line says why", async () => {
  const status = await fleetStatus({ ...idleStatusDeps(1), trialIdle: () => ({ unread: "usage: remote.ts submit" }) });
  assert.match(status.trialLines[0]!, /^TRIAL a11y-worker-10: r@1\.0\.0 for A11-1050 since \S+$/);
  assert.equal(status.trialLines[1], "TRIAL idle boxes and waits unread: usage: remote.ts submit");
  assert.equal(status.trialIdleUnread, "usage: remote.ts submit");
});

test("A11-1092: the live reading of the idle boxes is `fleet trial idle --json`; a refusal, an unread answer or no JSON is why, never no boxes", async () => {
  const read = (code: number, stdout: string, stderr = "") => readTrialIdleLive({ cli: async (argv, deps) => {
    assert.deepEqual(argv, ["trial", "idle", "--json"]);
    deps.out(stdout);
    deps.err(stderr);
    return code;
  } });
  assert.deepEqual(await read(0, JSON.stringify({ unread: null, boxes: [IDLE_BOX] })), { boxes: [IDLE_BOX] });
  assert.deepEqual(await read(2, "", "usage: remote.ts submit|...\nmore\n"), { unread: "usage: remote.ts submit|..." });
  assert.deepEqual(await read(2, ""), { unread: "fleet trial idle exited 2" });
  assert.deepEqual(await read(0, JSON.stringify({ unread: "the ledger is unreadable", boxes: null })), { unread: "the ledger is unreadable" });
  assert.deepEqual(await read(0, JSON.stringify({ boxes: null })), { unread: "fleet trial idle answered no boxes" });
  assert.match((await read(0, "nonsense") as { unread: string }).unread, /did not answer JSON/);
});
