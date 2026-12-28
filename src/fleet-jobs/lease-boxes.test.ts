/**
 * `boxes` IN `fleet lease list --json` (A11-1088): through `remote.ts`'s own `lease-list`, over a real job store and a real lease ledger in temp
 * folders, with the records handed in. No box and no control plane.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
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
const swept = (unreachable: string[], names = FLEET.map((box) => box.name)): SinceRead => ({ record: { version: 1, sweptAt: SINCE,
  boxes: Object.fromEntries(names.map((name) => [name, { unreachableSince: unreachable.includes(name) ? SINCE : null, offBuildSince: null, offBuildFields: [] }])) } });

/** One lease and one job in the queue behind it, so that `leases` and `queue` have something to say. */
function rig() {
  const t = harness({ now: () => NOW });
  assert.ok(t.ledger.tryTake({ id: "fj-holder", holder: holderOf("fj-holder"), kind: "capture", label: "another", boxes: ["leased"] }).taken);
  const id = t.submit({ kind: "named", names: ["leased"] });
  const request = t.store.readRequest(id);
  assert.ok(request?.ok);
  ledgerClaims(t.ledger).enqueue(request.value);
  const answer = (records: Pick<RemoteDeps, "idleFleet" | "sweep">) => {
    const reply = remote(["lease-list"], { store: t.store, ledger: t.ledger, known: () => FLEET.map((box) => box.name), now: () => NOW, ...records });
    assert.equal(reply.code, 0, reply.stderr);
    return JSON.parse(reply.stdout) as { leases: unknown[]; queue: unknown[]; boxes: unknown; boxesUnread?: string };
  };
  return { answer };
}

const fleet = (drifting = DRIFT("drifting", "trial"), trials = [trialOn("trial")]) => (): IdleFleet => idleFleetOf(FLEET, driftFrom(drifting), { records: trials });
const readable = { idleFleet: fleet(), sweep: () => swept(["unreachable"]) };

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
  const { boxes } = rig().answer({ idleFleet: fleet(DRIFT("parked", "unreachable"), []), sweep: () => swept(["parked", "unreachable"]) });
  assert.deepEqual(rowOf(boxes, "parked"), { box: "parked", out: "parked since 2026-12-22: no answer", trial: null });
  assert.deepEqual(rowOf(boxes, "unreachable"), { box: "unreachable", out: `unreachable since ${SINCE}`, trial: null });
});

test("a box the sweep record does not name yet is not out for that", () => {
  const { boxes } = rig().answer({ ...readable, sweep: () => swept([], ["leased"]) });
  assert.deepEqual(rowOf(boxes, "free"), { box: "free", out: null, trial: null });
});

const raise = (why: string) => (): never => { throw new Error(why); };

const UNREAD: [string, Pick<RemoteDeps, "idleFleet" | "sweep">, string][] = [
  ["the trial records", { ...readable, idleFleet: () => idleFleetOf(FLEET, {}, { unreadable: "trials.json is not JSON" }) }, "trials.json is not JSON"],
  ["the drift record", { ...readable, idleFleet: fleet("not json") }, "the fleet drift record is not JSON"],
  ["the inventory", { ...readable, idleFleet: raise("the control plane could not be reached") }, "the control plane could not be reached"],
  ["the sweep record", { ...readable, sweep: () => ({ unreadable: "the sweep record is empty" }) }, "the sweep record is empty"],
  ["a sweep that never ran", { ...readable, sweep: () => ({ missing: true as const }) }, "no sweep has run yet (a11y-fleet-sweep.timer)"],
  ["no records at all", {}, "no fleet records are configured"],
  ["no inventory reader", { sweep: readable.sweep }, "no fleet records are configured"],
  ["no sweep reader", { idleFleet: readable.idleFleet }, "no fleet records are configured"],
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
