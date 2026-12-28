/**
 * THE JOB SERVICE WAITS LONGER THAN THE PINNED WORKER MAY TAKE (A11-1071). Here and not beside `runner.ts`, as `page-fault-codes.test.ts` is: only this
 * repository's install holds the worker release `deploy-pins.json` names, so a later pin that outgrows the service fails here. The unit's
 * `TimeoutStopSec` is held above the service's limit by `src/fleet-jobs/fleet-jobs-unit.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CAPTURE_HARD_TIMEOUT_DEFAULT_MS } from "@a11ign/screenreader-worker/capture-pure";
import { harness } from "../src/fleet-jobs/runner.fixture.ts";
import { CAPTURE_LIMIT_MS, Runner } from "../src/fleet-jobs/runner.ts";
import { captureOn } from "../src/fleet-jobs/service.ts";

/** What a worker may add before its hard timeout starts to run: the preparation of the desktop. */
const DESKTOP_PREPARATION_MS = 60_000;
/** The hard timeout that fits a full Tab walk (A11-1071), which the pin does not hold yet. */
const FULL_WALK_HARD_TIMEOUT_MS = 720_000;

test("the service's limit on one capture is above the pinned worker's longest answer, and above a full walk's", () => {
  assert.equal(typeof CAPTURE_HARD_TIMEOUT_DEFAULT_MS, "number", "positive control: the pinned worker states its hard timeout");
  for (const hardTimeout of [CAPTURE_HARD_TIMEOUT_DEFAULT_MS, FULL_WALK_HARD_TIMEOUT_MS]) {
    assert.ok(CAPTURE_LIMIT_MS > DESKTOP_PREPARATION_MS + hardTimeout, `${CAPTURE_LIMIT_MS} ms is not above ${DESKTOP_PREPARATION_MS} + ${hardTimeout}`);
  }
});

test("the service sends each capture with that limit, not the capture client's default", async () => {
  const sent: unknown[] = [];
  await captureOn(async (options) => { sent.push(options); return { status: 200 } as never; })({ name: "w2", url: "http://w2" }, { url: "https://x.test/" });
  assert.deepEqual(sent, [{ worker: "http://w2", body: { url: "https://x.test/" }, timeoutMs: CAPTURE_LIMIT_MS }]);
});

test("a box still busy with a capture is waited for as long as a capture may take", async () => {
  let skipped = 0;
  let sent = 0;
  const t = harness({ capture: async () => (sent++ === 0 ? { status: 429, json: {} } : { status: 200, json: {} }), health: async () => ({ busy: true, code: "c" }) });
  // The fixture's own short waits are left out, so the runner's defaults are what is read.
  const { busyWaitMs: _wait, busyPollMs: _poll, ...deps } = t.deps;
  const runner = new Runner({ ...deps, now: () => Date.now() + skipped, sleep: async (ms) => { skipped += ms; } });
  t.submit({ kind: "count", count: 1 }, { pages: ["https://x.test/a"] });
  await t.drain(runner);
  t.done();
  assert.ok(skipped >= CAPTURE_LIMIT_MS - 1_000 && skipped <= CAPTURE_LIMIT_MS + 10_000, `waited ${skipped} ms`);
});
