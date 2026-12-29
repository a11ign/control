// no-token: captureTimes -- PURE: the request and the records are made up here; nothing reaches `resolveDispatch`, `captureTimes` or `gh`.
/** WHICH BOXES A JOB THAT NAMES NONE CANNOT USE (A11-1114), by the records. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cannotUse } from "./cannot-use.ts";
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
