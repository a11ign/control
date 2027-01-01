/**
 * `boxes` IN `fleet lease list --json` (A11-1088): through `remote.ts`'s own `lease-list`, over a real job store and a real lease ledger in temp
 * folders, with the records handed in. No box and no control plane.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AsleepRead, AsleepRecords } from "../fleet-asleep/asleep.ts";
import type { SinceRead } from "../fleet-since.ts";
import type { TrialRecord } from "../fleet-trials.ts";
import { holderOf, ledgerClaims } from "./claims.ts";
import { driftFrom } from "./drift.ts";
import { idleFleetOf } from "./idle-boxes.ts";
import type { IdleFleet } from "./idle-boxes.ts";
import { remote } from "./remote.ts";
import type { RemoteDeps } from "./remote.ts";
import { harness } from "./runner.fixture.ts";

const NOW = Date.UTC(2026, 11, 28, 10, 0, 0);
const SINCE = "2026-12-28T06:00:00.000Z";
const FLEET: IdleFleet["boxes"] = [{ name: "free" }, { name: "leased" }, { name: "parked", parked: { since: "2026-12-22", reason: "no answer" } },
  { name: "unreachable" }, { name: "drifting" }, { name: "trial" }];
const DRIFT = (...boxes: string[]): string => JSON.stringify({ differences: boxes.map((box) => ({ box, field: "Edge", has: "1", wants: "2" })) });
const OFF_MANIFEST = "off the manifest: Edge is 1, the manifest wants 2";
const trialOn = (box: string): TrialRecord => ({ box, owner: "A11-1", release: "nvda-worker@1.0.0", code: "c", core: "c", startedAt: SINCE });

/** The sweep record naming every box it is given, each reachable unless it is in `unreachable`. */
const swept = (unreachable: string[], names = FLEET.map((box) => box.name), sweptAt = SINCE): SinceRead => ({ record: { version: 1, sweptAt,
  boxes: Object.fromEntries(names.map((name) => [name, { unreachableSince: unreachable.includes(name) ? SINCE : null, offBuildSince: null, offBuildFields: [] }])) } });

type Records = Pick<RemoteDeps, "idleFleet" | "sweep" | "asleep">;

/** One lease and one job in the queue behind it, so that `leases` and `queue` have something to say. */
function rig() {
  const t = harness({ now: () => NOW });
  assert.ok(t.ledger.tryTake({ id: "fj-holder", holder: holderOf("fj-holder"), kind: "capture", label: "another", boxes: ["leased"] }).taken);
  const id = t.submit({ kind: "named", names: ["leased"] });
  const request = t.store.readRequest(id);
  assert.ok(request?.ok);
  ledgerClaims(t.ledger).enqueue(request.value);
  const answer = (records: Records) => {
    const reply = remote(["lease-list"], { store: t.store, ledger: t.ledger, known: () => FLEET.map((box) => box.name), now: () => NOW, ...records });
    assert.equal(reply.code, 0, reply.stderr);
    return JSON.parse(reply.stdout) as { leases: unknown[]; queue: unknown[]; boxes: unknown; boxesUnread?: string };
  };
  return { answer };
}

const fleet = (drifting = DRIFT("drifting", "trial"), trials = [trialOn("trial")]) => (): IdleFleet => idleFleetOf(FLEET, driftFrom(drifting), { records: trials });
const NOT_ASLEEP: AsleepRecords = { stamps: {}, proofs: {}, failedWakes: {} };
const readable = { idleFleet: fleet(), sweep: () => swept(["unreachable"]), asleep: (): AsleepRead => NOT_ASLEEP };

test("`lease list` says of each inventory box whether it is out, and why, and whose trial it is on", () => {
  const reply = rig().answer(readable);
  assert.deepEqual(reply.boxes, [
    { box: "free", out: null, trial: null },
    { box: "leased", out: null, trial: null },
    { box: "parked", out: "parked since 2026-12-22: no answer", trial: null },
    { box: "unreachable", out: `unreachable since ${SINCE}`, trial: null },
    { box: "drifting", out: OFF_MANIFEST, trial: null },
    { box: "trial", out: null, trial: "A11-1" },
  ]);
  assert.equal("boxesUnread" in reply, false);
  assert.equal(reply.leases.length, 1);
  assert.equal(reply.queue.length, 1);
});

const rowOf = (boxes: unknown, name: string) => (boxes as { box: string }[]).find((row) => row.box === name);

test("a trial box that is unreachable or parked is out, and keeps its trial", () => {
  const trials = [trialOn("unreachable"), trialOn("parked")];
  const { boxes } = rig().answer({ ...readable, idleFleet: fleet(DRIFT(), trials) });
  assert.deepEqual(rowOf(boxes, "unreachable"), { box: "unreachable", out: `unreachable since ${SINCE}`, trial: "A11-1" });
  assert.deepEqual(rowOf(boxes, "parked"), { box: "parked", out: "parked since 2026-12-22: no answer", trial: "A11-1" });
});

test("the first reason that applies is given: parked, then unreachable, then drift", () => {
  const { boxes } = rig().answer({ ...readable, idleFleet: fleet(DRIFT("parked", "unreachable"), []), sweep: () => swept(["parked", "unreachable"]) });
  assert.deepEqual(rowOf(boxes, "parked"), { box: "parked", out: "parked since 2026-12-22: no answer", trial: null });
  assert.deepEqual(rowOf(boxes, "unreachable"), { box: "unreachable", out: `unreachable since ${SINCE}`, trial: null });
});

test("a box the sweep record does not name yet is not out for that", () => {
  const { boxes } = rig().answer({ ...readable, sweep: () => swept([], ["leased"]) });
  assert.deepEqual(rowOf(boxes, "free"), { box: "free", out: null, trial: null });
});

// The times of 2026-12-29: the power-off's stamp, and the sweep that found the box silent because it ran across the switching off.
const STAMPED = Date.parse("2026-12-29T08:20:18Z");
const SWEPT = "2026-12-29T08:21:22.000Z";
const SWEPT_SILENT = `unreachable since ${SWEPT}`;
const OVERLAPPED: SinceRead = { record: { version: 1, sweptAt: SWEPT, boxes: { unreachable: { unreachableSince: SWEPT, offBuildSince: null, offBuildFields: [] } } } };

/** The row of the box the sweep found silent, with the power-off's records as given. */
function silentRow({ stamp, proof, wakeFailed }: { stamp?: number; proof?: number; wakeFailed?: number }, drifting = DRIFT()): unknown {
  const records: AsleepRecords = { stamps: stamp === undefined ? {} : { unreachable: stamp }, proofs: proof === undefined ? {} : { unreachable: proof },
    failedWakes: wakeFailed === undefined ? {} : { unreachable: wakeFailed } };
  const { boxes } = rig().answer({ idleFleet: fleet(drifting, []), sweep: () => OVERLAPPED, asleep: () => records });
  return rowOf(boxes, "unreachable");
}

const ASLEEP: [string, Parameters<typeof silentRow>[0], string | null][] = [
  ["a box we switched off, proven before that, is not out", { stamp: STAMPED, proof: STAMPED - 60_000 }, null],
  ["a stamped box with no proof has failed a wake, and is out", { stamp: STAMPED }, SWEPT_SILENT],
  ["a box whose wake failed since the stamp is out, though its old proof survived (A11-1218)", { stamp: STAMPED, proof: STAMPED - 60_000, wakeFailed: STAMPED + 10_000 }, SWEPT_SILENT],
  ["a wake after the power-off and not after the sweep leaves the finding", { stamp: STAMPED, proof: STAMPED + 10_000 }, SWEPT_SILENT],
  ["a box woken since the sweep is not out, though its stamp is still there", { stamp: STAMPED, proof: Date.parse(SWEPT) + 1 }, null],
];

for (const [what, records, out] of ASLEEP) {
  test(what, () => {
    assert.deepEqual(silentRow(records), { box: "unreachable", out, trial: null });
  });
}

test("an asleep box that is off the manifest is out for its drift", () => {
  assert.deepEqual(silentRow({ stamp: STAMPED, proof: STAMPED - 60_000 }, DRIFT("unreachable")), { box: "unreachable", out: OFF_MANIFEST, trial: null });
});

test("with the power-off's records unreadable the sweep's finding stands, and the boxes are still answered", () => {
  const { boxes } = rig().answer({ ...readable, asleep: () => ({ unreadable: "runs/fleet-wake-proof.json is not a wake-proof ledger" }) });
  assert.deepEqual(rowOf(boxes, "unreachable"), { box: "unreachable", out: `unreachable since ${SINCE}`, trial: null });
});

test("a parked box that is stamped keeps the parked words", () => {
  const records: AsleepRecords = { stamps: { parked: STAMPED }, proofs: { parked: STAMPED - 60_000 }, failedWakes: {} };
  const { boxes } = rig().answer({ ...readable, sweep: () => swept(["parked"]), asleep: () => records });
  assert.deepEqual(rowOf(boxes, "parked"), { box: "parked", out: "parked since 2026-12-22: no answer", trial: null });
});

const raise = (why: string) => (): never => { throw new Error(why); };

const UNREAD: [string, Records, string][] = [
  ["the trial records", { ...readable, idleFleet: () => idleFleetOf(FLEET, {}, { unreadable: "trials.json is not JSON" }) }, "trials.json is not JSON"],
  ["the drift record", { ...readable, idleFleet: fleet("not json") }, "the fleet drift record is not JSON"],
  ["the inventory", { ...readable, idleFleet: raise("the control plane could not be reached") }, "the control plane could not be reached"],
  ["the sweep record", { ...readable, sweep: () => ({ unreadable: "the sweep record is empty" }) }, "the sweep record is empty"],
  ["a sweep that never ran", { ...readable, sweep: () => ({ missing: true as const }) }, "no sweep has run yet (a11y-fleet-sweep.timer)"],
  ["no records at all", {}, "no fleet records are configured"],
  ["no inventory reader", { ...readable, idleFleet: undefined }, "no fleet records are configured"],
  ["no sweep reader", { ...readable, sweep: undefined }, "no fleet records are configured"],
  ["no asleep reader", { ...readable, asleep: undefined }, "no fleet records are configured"],
];

for (const [what, records, why] of UNREAD) {
  test(`with ${what} unread, \`boxes\` is null and says why, and the leases and the queue are as before`, () => {
    const t = rig();
    const reply = t.answer(records);
    const before = t.answer(readable);
    assert.equal(reply.boxes, null);
    assert.ok(reply.boxesUnread?.startsWith(why), String(reply.boxesUnread));
    assert.deepEqual(reply.leases, before.leases);
    assert.deepEqual(reply.queue, before.queue);
  });
}
