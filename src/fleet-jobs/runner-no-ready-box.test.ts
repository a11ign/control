/**
 * A11-766: a `ready` or count job that finds no box it may use (every box drifting, for instance on another ticket's trial) waits in the queue instead
 * of failing on arrival, for `noBoxWaitMs` at most. A named job on a drifting box still fails at start.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOXES, harness } from "./runner.fixture.ts";

const DRIFT = "off the manifest: Worker code is trialcode0019, the manifest wants manifestcode15";
const allDrifting = (): Record<string, string> => Object.fromEntries(BOXES.map((b) => [b.name, DRIFT]));
const ONE_SECOND = 1000;

test("a ready job with every box drifting and nothing held stays queued", async () => {
  const t = harness({ drift: allDrifting });
  const id = t.submit({ kind: "ready" });
  await t.drain();
  assert.equal(t.store.readState(id), null, "no state file: the job has not started and has not failed");
  assert.notEqual(t.ledger.place(id), null, "it is in the ledger's queue");
  assert.ok(t.log.some((line) => line.includes(`${id}: the job stays queued`)));
  t.done();
});

test("it starts when a box comes back, and ends done", async () => {
  const drift = allDrifting();
  const t = harness({ drift: () => drift });
  const id = t.submit({ kind: "ready" });
  await t.drain();
  assert.equal(t.store.readState(id), null);
  delete drift.w3;
  await t.drain();
  assert.deepEqual(t.state(id).boxes, ["w3"]);
  assert.equal(t.state(id).state, "done");
  t.done();
});

test("a count job with every box drifting waits the same way", async () => {
  const drift = allDrifting();
  const t = harness({ drift: () => drift });
  const id = t.submit({ kind: "count", count: 2 });
  await t.drain();
  assert.equal(t.store.readState(id), null);
  delete drift.w2;
  delete drift.w4;
  await t.drain();
  assert.equal(t.state(id).state, "done");
  assert.deepEqual([...t.state(id).boxes].sort(), ["w2", "w4"]);
  t.done();
});

test("it fails only after noBoxWaitMs, naming the last reason", async () => {
  let clock = Date.UTC(2026, 11, 20, 12, 0, 0);
  const t = harness({ drift: allDrifting, now: () => clock, noBoxWaitMs: ONE_SECOND });
  const id = t.submit({ kind: "ready" });
  await t.drain();
  assert.equal(t.store.readState(id), null, "inside the bound it still waits");
  clock += 2 * ONE_SECOND;
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /^no box could be had for 1s: no box is free/);
  t.done();
});

test("a named job on a drifting box still fails at start", async () => {
  const t = harness({ drift: allDrifting });
  const id = t.submit({ kind: "named", names: ["w2"] });
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /w2 is off the manifest/);
  t.done();
});
