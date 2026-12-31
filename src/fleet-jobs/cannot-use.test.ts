// no-token: captureTimes -- PURE: the request and the records are made up here; nothing reaches `resolveDispatch`, `captureTimes` or `gh`.
/** WHICH BOXES A JOB THAT NAMES NONE CANNOT USE (A11-1114), by the records. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { NOT_READY_OR_HAD, cannotUse, leftOut } from "./cannot-use.ts";
import { remote } from "./remote.ts";
import { harness } from "./runner.fixture.ts";
import { queueLines } from "./view.ts";
import type { QueueView } from "./view.ts";
import type { IdleFleet } from "./idle-boxes.ts";
import type { JobRequest } from "./types.ts";

const FLEET: IdleFleet = {
  boxes: [{ name: "fit" }, { name: "parked", parked: { since: "2026-12-20", reason: "no answer" } }, { name: "drifting" }, { name: "trial" }],
  drifting: { drifting: "off the manifest: Edge" },
  trials: [{ box: "trial", owner: "A11-9", release: "p@1", code: "new", core: "7".repeat(40), startedAt: "2026-12-29T05:00:00Z" }],
};
const request = (over: Partial<JobRequest> = {}): JobRequest => ({ boxes: { kind: "count", count: 1 }, ...over }) as JobRequest;
const trial = { layer: "nvda-worker" as const, package: "p", version: "1", code: "new" };

test("a count or `ready` job cannot use a parked box, a drifting one or one on a trial", () => {
  assert.deepEqual(cannotUse(request(), FLEET), ["parked", "drifting", "trial"]);
  assert.deepEqual(cannotUse(request({ boxes: { kind: "ready" } }), FLEET), ["parked", "drifting", "trial"]);
});

test("a trial job can use only the boxes a record says carry its release", () => {
  assert.deepEqual(cannotUse(request({ trial }), FLEET), ["fit", "parked", "drifting"]);
});

test("a facts job is kept only off a parked box", () => {
  assert.deepEqual(cannotUse(request({ kind: "facts" }), FLEET), ["parked"]);
});

test("a job that named its boxes lists none: it reserves those and no others", () => {
  assert.deepEqual(cannotUse(request({ boxes: { kind: "named", names: ["parked"] } }), FLEET), []);
});

const PARKED = "parked since 2026-12-20: no answer";
const ON_TRIAL = "on A11-9's trial of p@1 since 2026-12-29T05:00:00Z";

test("A11-1166: each box left out has its reason: the records' own, or that the place says so", () => {
  assert.deepEqual(leftOut(request(), FLEET, ["fit", "drifting"]), [
    { box: "drifting", reason: "off the manifest: Edge" }, { box: "fit", reason: NOT_READY_OR_HAD }, { box: "parked", reason: PARKED }, { box: "trial", reason: ON_TRIAL },
  ]);
  assert.deepEqual(leftOut(request({ trial }), FLEET, []).map(({ reason }) => reason), ["no trial record puts p@1 on it", "no trial record puts p@1 on it", PARKED]);
  assert.deepEqual(leftOut(request({ boxes: { kind: "named", names: ["trial", "fit"] } }), FLEET, []), [{ box: "trial", reason: ON_TRIAL }]);
});

/** `fleet job status` of a job queued with a place that cannot use `placed`. */
function statusOf(placed: string[], idleFleet: () => IdleFleet): QueueView {
  const t = harness();
  const id = t.submit({ kind: "count", count: 1 });
  t.ledger.enqueue({ id, holder: `fleet-jobs:${id}`, kind: "capture", label: "A11-1166", want: { count: 1 }, cannotUse: placed, enqueuedAt: Date.now() });
  const said = remote(["status", id], { store: t.store, ledger: t.ledger, idleFleet, known: () => FLEET.boxes.map((box) => box.name), stdin: () => "" });
  t.done();
  return (JSON.parse(said.stdout) as { queue: QueueView }).queue;
}

test("A11-1166: the status of a job no box is known to come free for names why each box is left out", () => {
  const queue = statusOf(["fit", "parked", "drifting", "trial"], () => FLEET);
  assert.deepEqual(queueLines(queue).slice(1, 6), [
    "estimated start: unknown (no box it can use is known to come free)",
    "  drifting is left out: off the manifest: Edge",
    `  fit is left out: ${NOT_READY_OR_HAD}`,
    `  parked is left out: ${PARKED}`,
    `  trial is left out: ${ON_TRIAL}`,
  ]);
});

test("A11-1166: with a start known no box is listed, and records that cannot be read are said in one line", () => {
  const known = statusOf(["parked"], () => FLEET);
  assert.notEqual(known.estimatedStart, null);
  assert.equal(known.leftOut, undefined);
  const unread = statusOf(["fit", "parked", "drifting", "trial"], () => { throw new Error("made-up damage"); });
  assert.ok(queueLines(unread).includes("  why each box is left out cannot be told: made-up damage"));
});
