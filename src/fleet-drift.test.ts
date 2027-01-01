/**
 * A11-205: `fleet:drift`, the hourly read of every box against `deploy-pins.json`, and the record the announcement is made from.
 *
 * Every test drives the real `readFleetDrift` / `driftRecordOf` over invented probes: nothing reaches a box. Each failing case has a negative control
 * (a fleet on the manifest passes) so "fails" is not what an empty or broken reading would print anyway.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { bookedReading, readFleetDrift, driftRecordOf, driftExitCode, DRIFT_EXIT, driftLines, youngDriftLines, driftingBoxes, parseDriftRecord, parseFreezeRun, previousRecordOf, readPreviousRecord, writeDriftRecord,
  FLEET_DRIFT_PATH, ledgerDirRefusal, workersToRead } from "./fleet-drift.ts";
import { FREEZE_DAY_PATH } from "./fleet-leases/freeze-day.ts";
import type { FreezeDay } from "./fleet-leases/freeze-day.ts";
import type { DriftRecord, FreezeRun } from "./fleet-drift.ts";
import type { WorkerProbe } from "./fleet-status.ts";
import { LeaseLedger } from "./fleet-leases/ledger.ts";
import { rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { readExpectedFleet } from "./fleet-pins.ts";
import { OFF_BUILD_OVERDUE_MS } from "./fleet-since.ts";
import { driftFrom } from "./fleet-jobs/drift.ts";
import type { TrialReading, TrialRecord } from "./fleet-trials.ts";

const EXPECTED = { Windows: "26300.9711", Edge: "156.0.4314.42", NVDA: "2026.1.1", "Worker code": "47dcd71db00697b3", Display: "1920x1080" };
const ON_MANIFEST = { windows: "26300.9711", edge: "156.0.4314.42", nvda: "2026.1.1", code: "47dcd71db00697b3", display: "1920x1080" };
type Reading = Partial<typeof ON_MANIFEST>;
const NOW = new Date("2026-10-25T10:00:00.000Z");
const LATER = new Date("2026-10-25T11:00:00.000Z");

const boxName = (n: number) => `a11y-worker-${n}`;
const workerOf = (n: number) => ({ name: boxName(n), url: `http://192.0.2.${n}:8765` });

/** A reachable probe whose `/health` carries exactly the readings given; a key left out is a field the box did not report. */
function answering(n: number, box: Reading = {}, ...omit: (keyof Reading)[]): WorkerProbe {
  const reading = { ...ON_MANIFEST, ...box };
  for (const key of omit) delete reading[key];
  const environment: Record<string, unknown> = {};
  if (reading.edge !== undefined) environment.browserVersion = reading.edge;
  if (reading.nvda !== undefined) environment.screenReaderVersion = reading.nvda;
  if (reading.windows !== undefined) environment.windowsBuild = reading.windows;
  if (reading.display !== undefined) environment.displayMode = reading.display;
  return { ...workerOf(n), reachable: true, health: { ok: true, ready: true, busy: false, ...(reading.code === undefined ? {} : { code: reading.code }), environment } };
}
const silent = (n: number): WorkerProbe => ({ ...workerOf(n), reachable: false, error: "ETIMEDOUT" });

async function read(probes: WorkerProbe[], expected: () => typeof EXPECTED = () => EXPECTED) {
  return readFleetDrift({ workers: () => probes.map(({ name, url }) => ({ name, url })),
    probe: async (worker) => probes.find((probe) => probe.name === worker.name) as WorkerProbe, expected });
}
async function recordOf(probes: WorkerProbe[], { previous = null, previousUnreadable = false, freeze = null, now = NOW }: { previous?: DriftRecord | null; previousUnreadable?: boolean; freeze?: FreezeRun | null; now?: Date } = {}) {
  return driftRecordOf({ ...await read(probes), previous, previousUnreadable, freeze, now });
}

test("a fleet on the manifest has no difference, is exit 0, and says so (the negative control for every case below)", async () => {
  const record = await recordOf([answering(2), answering(3), answering(4)]);
  assert.deepEqual(record.differences, []);
  assert.equal(record.firstSeenAt, null);
  assert.equal(record.reachable, 3);
  assert.equal(driftExitCode(record), 0);
  assert.deepEqual(driftLines(record),
    ["fleet on the manifest — Windows: 26300.9711; Edge: 156.0.4314.42; NVDA: 2026.1.1; Worker code: 47dcd71db00697b3; Display: 1920x1080; all 3 boxes that answered"]);
});

// One case per kind of difference. In each, ONE box differs and the others sit on the manifest.
const KINDS: { kind: string; field: string; box: Reading; has: string; wants: string; }[] = [
  { kind: "Windows build", field: "Windows", box: { windows: "22631.6199" }, has: "22631.6199", wants: "26300.9711" },
  { kind: "Edge", field: "Edge", box: { edge: "157.0.1.1" }, has: "157.0.1.1", wants: "156.0.4314.42" },
  { kind: "NVDA", field: "NVDA", box: { nvda: "2025.3" }, has: "2025.3", wants: "2026.1.1" },
  { kind: "display", field: "Display", box: { display: "1024x768" }, has: "1024x768", wants: "1920x1080" },
  { kind: "worker code", field: "Worker code", box: { code: "25bb45d9b38d7a62" }, has: "25bb45d9b38d7a62", wants: "47dcd71db00697b3" },
];
for (const { kind, field, box, has, wants } of KINDS) {
  test(`one box off the manifest on ${kind} fails with exit 3, naming the box, the field, what it has and what the manifest wants`, async () => {
    const record = await recordOf([answering(2), answering(3), answering(5, box)]);
    assert.deepEqual(record.differences, [{ box: boxName(5), field, has, wants, carried: false, since: NOW.toISOString() }]);
    assert.deepEqual(driftLines(record), [`fleet OFF THE MANIFEST — a11y-worker-5 ${field} has ${has}, the manifest wants ${wants}`]);
    assert.equal(record.firstSeenAt, NOW.toISOString());
    assert.equal(driftExitCode(record), 3);
  });
}

test("a reachable box that reports no value for a field differs (has: null): a field nobody reported is not agreement", async () => {
  const record = await recordOf([answering(2), { ...answering(3, {}, "code", "nvda") }]);
  assert.deepEqual(record.differences.map(({ box, field, has }) => [box, field, has]), [[boxName(3), "NVDA", null], [boxName(3), "Worker code", null]]);
  assert.match(driftLines(record)[0], /a11y-worker-3 NVDA unreported, the manifest wants 2026\.1\.1/);
  assert.equal(driftExitCode(record), 3);
});

test("a fleet that agrees with itself but not with the manifest fails: this is what comparing boxes with each other cannot see", async () => {
  const record = await recordOf([2, 3, 4].map((n) => answering(n, { edge: "155.0.4283.62" })));
  assert.deepEqual(record.differences.map(({ box, field }) => `${box} ${field}`), ["a11y-worker-2 Edge", "a11y-worker-3 Edge", "a11y-worker-4 Edge"]);
  assert.equal(driftExitCode(record), 3);
});

test("an unreachable box is unread, not a difference: it is named, and the rest still pass", async () => {
  const record = await recordOf([answering(2), silent(9), answering(3)]);
  assert.deepEqual(record.differences, []);
  assert.deepEqual(record.unreachable, [boxName(9)]);
  assert.equal(record.reachable, 2);
  assert.equal(record.total, 3);
  assert.equal(driftExitCode(record), 0);
  assert.match(driftLines(record).join("\n"), /not read \(unreachable, not a difference\): a11y-worker-9/);
});

test("nothing answering is exit 4, not 3 and not 0: no box was compared; and 4 is not 1, which Node returns for a script it cannot load", async () => {
  const record = await recordOf([silent(2), silent(3)]);
  assert.equal(driftExitCode(record), 4);
  assert.deepEqual(DRIFT_EXIT, { ON_MANIFEST: 0, REFUSED: 2, DIFFERS: 3, NOTHING_ANSWERED: 4 });
  const unit = readFileSync(new URL("../ansible/files/a11y-fleet-drift.service", import.meta.url), "utf8");
  assert.match(unit, /^SuccessExitStatus=4$/m, "the hourly unit excuses a fleet asleep, and only that");
  assert.doesNotMatch(unit, /^SuccessExitStatus=.*\b[123]\b/m, "neither a difference (3) nor Node's own failure (1) is excused");
  assert.match(driftLines(record).join("\n"), /no box answered: nothing was compared/);
});

test("an unreadable manifest is exit 3 even when no box answered: a broken manifest must not read as a quiet night", async () => {
  const none = driftRecordOf({ ...await read([silent(2)], () => { throw new Error("deploy-pins.json declares no `windows`"); }), previous: null, freeze: null, now: NOW });
  assert.equal(none.reachable, 0);
  assert.equal(driftExitCode(none), 3);
});

test("a manifest that cannot be read FAILS the reading with its reason, because a check with no expectation passes every box", async () => {
  const record = await recordOf([answering(2)]);
  assert.equal(driftExitCode(record), 0, "premise: the same fleet passes when the manifest reads");
  const unreadable = driftRecordOf({ ...await read([answering(2)], () => { throw new Error("deploy-pins.json declares no `windows`"); }),
    previous: null, freeze: null, now: NOW });
  assert.match(unreadable.unreadable ?? "", /declares no `windows`/);
  assert.equal(unreadable.expected, null);
  assert.equal(unreadable.firstSeenAt, NOW.toISOString());
  assert.equal(driftExitCode(unreadable), 3);
  assert.match(driftLines(unreadable)[0], /^fleet OFF THE MANIFEST — cannot compare 1 reachable box\(es\): deploy-pins\.json declares no `windows`/);
});

// --- the record --------------------------------------------------------------------------------------------------------------------------

test("the record's shape: names and versions only, the fields the announcement reads, and no address", async () => {
  const record = await recordOf([answering(2), answering(5, { edge: "157.0.1.1" }), silent(9)]);
  assert.deepEqual(Object.keys(record).sort(), ["asked", "carryLost", "checkedAt", "differences", "expected", "firstSeenAt", "freeze", "parked", "reachable", "skipped", "total", "trialBoxes", "trialRefusals", "unreachable", "unreadable"]);
  assert.deepEqual(record.expected, EXPECTED);
  assert.equal(record.checkedAt, NOW.toISOString());
  assert.deepEqual(Object.keys(record.differences[0]).sort(), ["box", "carried", "field", "has", "since", "wants"]);
  assert.doesNotMatch(JSON.stringify(record), /192\.0\.2|http:/, "an inventory name, never an address");
});

test("firstSeenAt is when the run of differences BEGAN: the next hour keeps it, a clean hour clears it, a new run starts again", async () => {
  const first = await recordOf([answering(2), answering(5, { edge: "157.0.1.1" })]);
  const second = await recordOf([answering(2), answering(5, { edge: "157.0.1.1" })], { previous: first, now: LATER });
  assert.equal(second.firstSeenAt, NOW.toISOString(), "the hold-down counts from the first sighting, not from the latest hour");
  assert.equal(second.checkedAt, LATER.toISOString());
  const clean = await recordOf([answering(2), answering(5)], { previous: second, now: new Date("2026-10-25T12:00:00.000Z") });
  assert.equal(clean.firstSeenAt, null);
  const again = await recordOf([answering(2), answering(5, { edge: "157.0.1.1" })], { previous: clean, now: new Date("2026-10-25T13:00:00.000Z") });
  assert.equal(again.firstSeenAt, "2026-10-25T13:00:00.000Z", "after a clean hour a new difference is a new run");
});

test("a box that differed and now does not answer keeps its last difference, marked carried: asleep is not back on the manifest", async () => {
  const first = await recordOf([answering(2), answering(5, { edge: "157.0.1.1" })]);
  const asleep = await recordOf([answering(2), silent(5)], { previous: first, now: LATER });
  assert.deepEqual(asleep.differences, [{ box: boxName(5), field: "Edge", has: "157.0.1.1", wants: "156.0.4314.42", carried: true, since: NOW.toISOString() }]);
  assert.equal(asleep.firstSeenAt, NOW.toISOString());
  assert.equal(driftExitCode(asleep), 3);
  assert.match(driftLines(asleep)[0], /\(last read; it could not be compared again this time\)$/);
  // and the box, answering again on the manifest, clears it
  const back = await recordOf([answering(2), answering(5)], { previous: asleep, now: new Date("2026-10-25T12:00:00.000Z") });
  assert.deepEqual(back.differences, []);
  // negative control: a box that was never off the manifest carries nothing when it sleeps
  const never = await recordOf([answering(2), silent(5)], { previous: await recordOf([answering(2), answering(5)]), now: LATER });
  assert.deepEqual(never.differences, []);
});

test("a carried difference is dropped when the manifest has moved: it was a fact about the old manifest", async () => {
  const first = await recordOf([answering(5, { edge: "157.0.1.1" })]);
  const moved = driftRecordOf({ ...await read([silent(5)], () => ({ ...EXPECTED, Edge: "157.0.1.1" })), previous: first, freeze: null, now: LATER });
  assert.deepEqual(moved.differences, []);
});

/** The freeze's day as its wrapper writes it, with one box in each state. */
const freezeDay = (over: Partial<FreezeDay> = {}): string => JSON.stringify({ day: "2026-10-25", startedAt: "2026-10-25T04:11:00Z", checkedAt: "2026-10-25T20:21:07Z", frozen: [boxName(2)], putBack: {},
  putBackTally: { since: "2026-10-25", levers: {} }, unreachable: [], failed: [], leased: {}, unfinished: {}, parked: [], missed: {}, ...over } satisfies FreezeDay);

test("the freeze's day is carried into the record: what it put back, who it has not frozen, and who it missed", async () => {
  const freeze = parseFreezeRun(freezeDay({ putBack: { [boxName(3)]: ["wuauserv Start=4", "x disabled"] }, unreachable: [boxName(9)], failed: [boxName(4)], leased: { [boxName(5)]: "fleet-jobs:fj-1" },
    unfinished: { [boxName(6)]: "the play wrote no record (exit 2)" }, missed: { [boxName(4)]: { why: "not-held", reason: "a lever did not hold", since: "2026-10-25T05:20:00Z" } } }));
  assert.ok(freeze);
  const record = await recordOf([answering(2)], { freeze });
  assert.deepEqual(parseDriftRecord(JSON.stringify(record))?.freeze, freeze, "and it survives the record's file");
  assert.deepEqual(driftLines(record).filter((line) => line.startsWith("the freeze")), [
    "the freeze put back, at 2026-10-25T20:21:07Z: a11y-worker-3 (wuauserv Start=4, x disabled)",
    "the freeze did not reach, at 2026-10-25T20:21:07Z: a11y-worker-9",
    "the freeze did not hold on, at 2026-10-25T20:21:07Z: a11y-worker-4",
    "the freeze has not got a lease yet on, at 2026-10-25T20:21:07Z: a11y-worker-5 (fleet-jobs:fj-1)",
    "the freeze has no verdict yet on, at 2026-10-25T20:21:07Z: a11y-worker-6 (the play wrote no record (exit 2))",
    "the freeze MISSED, at 2026-10-25T20:21:07Z: a11y-worker-4 (since 2026-10-25T05:20:00Z: a lever did not hold)",
  ]);
  assert.equal(driftExitCode(record), 0, "a freeze line is carried for the record; only a difference from the manifest fails the check");
});

test("a freeze day that is missing or malformed is no freeze lines, not a crash; and a drift record from before it still reads", () => {
  for (const text of [null, "{not json", "[]", JSON.stringify({ putBack: {} })]) assert.equal(parseFreezeRun(text), null);
  const old = { ...recordWith(null), freeze: { checkedAt: "2026-10-25T04:11:00Z", scope: "the fleet", putBack: {}, unreachable: [boxName(2)], failed: [] } };
  assert.deepEqual(parseDriftRecord(JSON.stringify(old))?.freeze, { checkedAt: "2026-10-25T04:11:00Z", putBack: {}, unreachable: [boxName(2)], failed: [], leased: {}, unfinished: {}, missed: {} });
  assert.deepEqual([FREEZE_DAY_PATH, FLEET_DRIFT_PATH], ["runs/fleet-freeze-day.json", "runs/fleet-drift.json"]);
});

test("A11-762: a recorded Display difference round-trips through the file, and a record from before the field (no Display in `expected`) reads with no expectation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-drift-display-"));
  const path = join(dir, "runs", "fleet-drift.json");
  const record = await recordOf([answering(2), answering(11, { display: "1024x768" })]);
  assert.deepEqual(record.differences.map(({ box, field, has, wants }) => [box, field, has, wants]), [[boxName(11), "Display", "1024x768", "1920x1080"]]);
  writeDriftRecord(path, record);
  assert.deepEqual(parseDriftRecord(readFileSync(path, "utf8"))?.differences, record.differences);
  const old = Object.fromEntries(Object.entries(record.expected as Record<string, string>).filter(([field]) => field !== "Display"));
  assert.equal(parseDriftRecord(JSON.stringify({ ...record, expected: old }))?.expected, null);
});

test("a record written to disk reads back as the record, and a half-written or foreign file reads as no previous record", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-drift-"));
  const path = join(dir, "runs", "fleet-drift.json");
  const record = await recordOf([answering(2), answering(5, { windows: "22631.6199" }), silent(9)]);
  writeDriftRecord(path, record);
  assert.deepEqual(parseDriftRecord(readFileSync(path, "utf8")), record);
  assert.equal(parseDriftRecord(null), null);
  assert.equal(parseDriftRecord("{\"checkedAt\": "), null);
  assert.equal(parseDriftRecord(JSON.stringify({ hello: "world" })), null);
});

// --- use at dispatch -----------------------------------------------------------------------------------------------------------------------

test("driftingBoxes names the boxes that differ, once each, and none when the pool is on the manifest", async () => {
  const probes = [answering(2), answering(5, { edge: "157.0.1.1", nvda: "2025.3" }), answering(6)];
  const asked = (pool: WorkerProbe[]) => driftingBoxes(pool.map(({ name, url }) => ({ name, url })),
    { probe: async (worker) => probes.find((probe) => probe.name === worker.name) as WorkerProbe, expected: () => EXPECTED });
  assert.deepEqual(await asked(probes), { drifting: [boxName(5)] });
  assert.deepEqual(await asked([probes[0], probes[2]]), { drifting: [] }, "negative control: a pool without the box has nothing to leave out");
});

test("driftingBoxes cannot ask when the manifest cannot be read: it must not answer `nothing drifts`", async () => {
  const probes = [answering(2)];
  const answer = await driftingBoxes(probes.map(({ name, url }) => ({ name, url })),
    { probe: async () => probes[0], expected: () => { throw new Error("pnpm install --frozen-lockfile"); } });
  assert.deepEqual(answer, { cannotAsk: "pnpm install --frozen-lockfile" });
});

// --- a previous record that cannot be read (A11-205 review of #140) --------------------------------------------------------------------------

test("a previous record that EXISTS and cannot be read loses what the unreachable boxes last read as: the check fails and names them, rather than reading them as clean", async () => {
  const lost = await recordOf([answering(2), silent(9), silent(4)], { previousUnreadable: true });
  assert.deepEqual(lost.carryLost, [boxName(4), boxName(9)]);
  assert.equal(lost.firstSeenAt, NOW.toISOString(), "a failure begins here");
  assert.equal(driftExitCode(lost), 3);
  assert.match(driftLines(lost).join("\n"), /fleet CANNOT VOUCH — the previous record could not be read, so what a11y-worker-4, a11y-worker-9 last read as is lost/);
  assert.doesNotMatch(driftLines(lost).join("\n"), /fleet on the manifest/, "it does not also say the fleet is on the manifest");
  // NEGATIVE CONTROLS: the same fleet with a readable previous record (or none at all, a first run) loses nothing and passes.
  const first = await recordOf([answering(2), silent(9), silent(4)], { previousUnreadable: false });
  assert.deepEqual(first.carryLost, []);
  assert.equal(driftExitCode(first), 0);
  // With every box answering there is nothing to vouch for, so an unreadable record costs nothing.
  assert.deepEqual((await recordOf([answering(2), answering(3)], { previousUnreadable: true })).carryLost, []);
});

test("the loss lasts while the box stays silent (the next hour does not read it as clean), and ends when it answers", async () => {
  const lost = await recordOf([answering(2), silent(9)], { previousUnreadable: true });
  const stillSilent = await recordOf([answering(2), silent(9)], { previous: parseDriftRecord(JSON.stringify(lost)), now: LATER });
  assert.deepEqual(stillSilent.carryLost, [boxName(9)], "a box nobody has read since the loss is still unvouched");
  assert.equal(stillSilent.firstSeenAt, lost.firstSeenAt, "and the run of failure began when the loss did");
  assert.equal(driftExitCode(stillSilent), 3);
  const answered = await recordOf([answering(2), answering(9)], { previous: parseDriftRecord(JSON.stringify(stillSilent)), now: new Date("2026-10-25T12:00:00.000Z") });
  assert.deepEqual(answered.carryLost, []);
  assert.equal(answered.firstSeenAt, null);
  assert.equal(driftExitCode(answered), 0);
});

test("a missing previous record is a first run; one that is present and does not parse, or cannot be read, is a loss", () => {
  assert.deepEqual(previousRecordOf(null), { previous: null, previousUnreadable: false });
  assert.deepEqual(previousRecordOf("{\"checkedAt\": "), { previous: null, previousUnreadable: true });
  assert.deepEqual(previousRecordOf(JSON.stringify({ hello: "world" })), { previous: null, previousUnreadable: true });
  const missing = Object.assign(new Error("no such file"), { code: "ENOENT" });
  const denied = Object.assign(new Error("permission denied"), { code: "EACCES" });
  assert.deepEqual(readPreviousRecord("runs/fleet-drift.json", () => { throw missing; }), { previous: null, previousUnreadable: false });
  assert.deepEqual(readPreviousRecord("runs/fleet-drift.json", () => { throw denied; }), { previous: null, previousUnreadable: true });
  assert.equal(readPreviousRecord("runs/fleet-drift.json", () => "{\"checkedAt\": \"2026-10-25T10:00:00.000Z\", \"differences\": []}").previousUnreadable, false);
});

test("the hourly unit does not run when its refresh of the checkout failed: no `-` on the ExecStartPre", () => {
  const unit = readFileSync(new URL("../ansible/files/a11y-fleet-drift.service", import.meta.url), "utf8");
  const active = unit.split("\n").filter((line) => !line.startsWith("#"));
  assert.ok(active.some((line) => line.startsWith("ExecStartPre=/bin/sh -c ")), "premise: the unit refreshes the checkout before it reads");
  assert.ok(!active.some((line) => line.startsWith("ExecStartPre=-")),
    "a refresh that failed would let the check compare boxes with the manifest the fleet may have just left, and write that as the record");
});

// --- the hourly check takes a shared `read` lease (A11-244) -----------------------------------------------------------------------------------

function booked() {
  const dir = mkdtempSync(join(tmpdir(), "fleet-drift-leases-"));
  const ledger = new LeaseLedger(join(dir, "ledger.json"), { now: () => NOW.getTime() });
  return { dir, ledger, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A booked reading of the boxes given; `asked` collects the boxes the probe was sent to and the leases the ledger showed while it was. */
async function bookedRecord(probes: WorkerProbe[], ledger: LeaseLedger | null, previous: DriftRecord | null = null) {
  const asked: string[] = [];
  const during: { kind: string; boxes: string[] }[] = [];
  const answer = await bookedReading({ workers: probes.map(({ name, url }) => ({ name, url })), ledger, freeze: null, now: NOW,
    previous: { previous, previousUnreadable: false },
    deps: { expected: () => EXPECTED, probe: async (worker) => {
      asked.push(worker.name);
      for (const lease of ledger?.live().ok ? (ledger.live() as { ledger: { leases: { kind: string; boxes: string[]; holder: string }[] } }).ledger.leases : []) {
        if (lease.holder.startsWith("fleet-drift:")) during.push({ kind: lease.kind, boxes: lease.boxes });
      }
      return probes.find((probe) => probe.name === worker.name) as WorkerProbe;
    } } });
  return { ...answer, asked, during };
}

test("the `--record` run takes a shared `read` lease beside a capture, reads every box, and lets the lease go", async () => {
  const t = booked();
  assert.equal(t.ledger.tryTake({ id: "job-a", holder: "fleet-jobs:job-a", kind: "capture", label: "A11-244", boxes: [boxName(3)], ttlMs: 3_600_000 }).taken, true);
  const { record, asked, during, unbooked } = await bookedRecord([answering(2), answering(3), answering(4)], t.ledger);
  assert.deepEqual(asked.sort(), [boxName(2), boxName(3), boxName(4)], "the captured box is read too: a read is safe beside a capture");
  assert.deepEqual(during[0], { kind: "read", boxes: [boxName(2), boxName(3), boxName(4)] }, "while it read, the ledger showed one shared read lease on every box");
  assert.equal(unbooked, null);
  assert.deepEqual(record.skipped, {});
  assert.equal(record.reachable, 3);
  assert.deepEqual(t.ledger.held(), { [boxName(3)]: ["fleet-jobs:job-a"] }, "afterwards only the capture's lease is left");
  assert.equal(t.ledger.leaseOf("job-a")?.kind, "capture", "and the capture's lease is as it was");
  t.done();
});

test("a box under `maintain` is not read this hour: it is named, recorded as unread, and its last differences are carried", async () => {
  const t = booked();
  const first = await recordOf([answering(2), answering(3, { edge: "157.0.1.1" })]);
  assert.equal(first.differences.length, 1, "premise: a11y-worker-3 differs");
  t.ledger.tryTake({ id: "freeze:w3", holder: "fleet-freeze:run", kind: "maintain", label: "freeze", boxes: [boxName(3)], ttlMs: 3_600_000 });
  const { record, asked } = await bookedRecord([answering(2), answering(3), answering(4)], t.ledger, first);
  assert.deepEqual(asked.sort(), [boxName(2), boxName(4)], "the probe is never sent to the box under maintenance");
  assert.deepEqual(record.skipped, { [boxName(3)]: "under maintenance by fleet-freeze:run" });
  assert.deepEqual(record.unreachable, [boxName(3)]);
  assert.deepEqual(record.differences.map(({ box, carried }) => [box, carried]), [[boxName(3), true]], "its last differences are carried, not cleared");
  assert.match(driftLines(record).join("\n"), /not read this time \(a lease held the box.*a11y-worker-3 \(under maintenance by fleet-freeze:run\)/);
  assert.deepEqual(t.ledger.held(), { [boxName(3)]: ["fleet-freeze:run"] }, "the read lease is let go and the maintenance lease untouched");
  // NEGATIVE CONTROL: the same box with no maintenance lease is read, and nothing is skipped.
  const free = booked();
  const read = await bookedRecord([answering(2), answering(3), answering(4)], free.ledger, first);
  assert.deepEqual(read.asked.sort(), [boxName(2), boxName(3), boxName(4)]);
  assert.deepEqual(read.record.skipped, {});
  t.done(); free.done();
});

test("a person's `fleet:drift` (no ledger) takes no lease and reads every box", async () => {
  const { record, asked } = await bookedRecord([answering(2), answering(3)], null);
  assert.deepEqual(asked.sort(), [boxName(2), boxName(3)]);
  assert.deepEqual(record.skipped, {});
});

test("a ledger that cannot be read does not blind the check: every box is read, and the reason is returned", async () => {
  const t = booked();
  writeFileSync(join(t.dir, "ledger.json"), "{ not json");
  const { record, asked, unbooked } = await bookedRecord([answering(2), answering(3)], t.ledger);
  assert.deepEqual(asked.sort(), [boxName(2), boxName(3)]);
  assert.match(unbooked ?? "", /unreadable/);
  assert.deepEqual(record.skipped, {});
  t.done();
});

test("`skipped` survives a round trip, and a record from before booking has none", () => {
  const withSkipped = { ...recordWith(null), skipped: { [boxName(3)]: "under maintenance by x" } };
  assert.deepEqual(parseDriftRecord(JSON.stringify(withSkipped))?.skipped, withSkipped.skipped);
  assert.deepEqual(parseDriftRecord(JSON.stringify({ ...withSkipped, skipped: undefined }))?.skipped, {});
});

function recordWith(freeze: FreezeRun | null): DriftRecord {
  return { checkedAt: NOW.toISOString(), firstSeenAt: null, expected: EXPECTED, unreadable: null, reachable: 1, total: 1, unreachable: [], differences: [], freeze, carryLost: [], skipped: {}, asked: [], parked: [], trialBoxes: [], trialRefusals: [] };
}

test("when every box is under a lease the line says so, not that no box answered", async () => {
  const t = booked();
  t.ledger.tryTake({ id: "m", holder: "fleet-freeze:run", kind: "maintain", label: "freeze", boxes: [boxName(2), boxName(3)], ttlMs: 3_600_000 });
  const { record } = await bookedRecord([answering(2), answering(3)], t.ledger);
  assert.match(driftLines(record).join("\n"), /every box was under a lease: nothing was compared/);
  assert.doesNotMatch(driftLines(record).join("\n"), /no box answered/);
  assert.equal(driftExitCode(record), 4, "still excused by the unit: nothing was wrong, nothing could be read");
  t.done();
});

// --- A11-835: parked boxes, trials, and how old a difference must be ---------------------------------------------------------------------------

const HOUR = 3_600_000;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const TRIAL_CODE = "5936b67530156a24";
const TRIAL_NVDA = "2026.3.2";
const ON_TRIAL = { code: TRIAL_CODE, nvda: TRIAL_NVDA };
const trialOn = (n: number, over: Partial<TrialRecord> = {}): TrialRecord =>
  ({ box: boxName(n), owner: "A11-813", release: "r@0.26.0", code: TRIAL_CODE, core: "c".repeat(40), startedAt: at(-HOUR).toISOString(), nvda: TRIAL_NVDA, ...over });
const reading = (...records: TrialRecord[]): TrialReading => ({ trials: { records }, jobsOf: () => [] });
async function trialRecord(probes: WorkerProbe[], trials: TrialReading, { previous = null, now = NOW }: { previous?: DriftRecord | null; now?: Date } = {}) {
  return driftRecordOf({ ...await read(probes), previous, freeze: null, trials, now });
}

test("A11-835: a parked box is not asked, is named, and is in no count, even with an old difference and a lost record behind it", async () => {
  const t = booked();
  const mark = { since: "2026-12-22", reason: "kept off on purpose" };
  const before = { ...await recordOf([answering(2), answering(3, { edge: "157.0.1.1" })]), carryLost: [boxName(3)] };
  const asked: string[] = [];
  const run = (parked: boolean) => bookedReading({ ledger: t.ledger, freeze: null, now: LATER, previous: { previous: before, previousUnreadable: false },
    workers: [workerOf(2), { ...workerOf(3), ...(parked ? { parked: mark } : {}) }],
    deps: { expected: () => EXPECTED, probe: async (worker) => { asked.push(worker.name); return worker.name === boxName(2) ? answering(2) : silent(3); } } });
  const { record } = await run(true);
  assert.deepEqual(asked, [boxName(2)]);
  assert.deepEqual(record.parked, [boxName(3)]);
  assert.deepEqual([record.total, record.reachable, record.unreachable, record.carryLost, record.differences], [1, 1, [], [], []]);
  assert.equal(driftExitCode(record), 0);
  assert.ok(driftLines(record).includes("parked, so not read: a11y-worker-3"));
  assert.deepEqual(parseDriftRecord(JSON.stringify(record))?.parked, [boxName(3)]);
  assert.equal(driftExitCode((await run(false)).record), 3, "negative control: the same silent box, not parked, still fails");
  t.done();
});

test("A11-835: a trial's worker code and NVDA are marked with its owner, and neither fail the check nor begin a run of drift", async () => {
  const record = await trialRecord([answering(2), answering(6, ON_TRIAL)], reading(trialOn(6)));
  assert.deepEqual(record.differences.map(({ box, field, trial }) => [box, field, trial]), [[boxName(6), "NVDA", "A11-813"], [boxName(6), "Worker code", "A11-813"]]);
  assert.equal(record.firstSeenAt, null);
  assert.equal(driftExitCode(record), 0);
  assert.match(driftLines(record)[0], /^on trial for A11-813, not drift — a11y-worker-6 NVDA has 2026\.3\.2/);
  assert.doesNotMatch(driftLines(record).join("\n"), /OFF THE MANIFEST|fleet on the manifest/);
  assert.deepEqual(parseDriftRecord(JSON.stringify(record)), record, "the mark survives the file");
  assert.equal(driftExitCode(await trialRecord([answering(2), answering(6, ON_TRIAL)], reading())), 3, "negative control: no record of a trial, so it is drift");
});

test("A11-835: a third field on a trial box is drift, and the trial's own stay marked", async () => {
  const record = await trialRecord([answering(6, { ...ON_TRIAL, edge: "157.0.1.1" })], reading(trialOn(6)));
  assert.deepEqual(record.differences.filter(({ trial }) => trial === undefined).map(({ field }) => field), ["Edge"]);
  assert.equal(driftExitCode(record), 3);
  assert.equal(record.firstSeenAt, NOW.toISOString());
});

test("A11-835: a trial that excuses nothing leaves its differences as drift, and the record says why", async () => {
  const record = await trialRecord([answering(6, ON_TRIAL)], { trials: { unreadable: "trials.json is not JSON" }, jobsOf: () => [] });
  assert.equal(driftExitCode(record), 3);
  assert.ok(driftLines(record).includes("no trial is excused: trials.json is not JSON"));
});

test("A11-835: a trial box that falls asleep stays excused by its last-read code while the trial is owned, and is drift once it is not", async () => {
  const awake = await trialRecord([answering(2), answering(6, ON_TRIAL)], reading(trialOn(6)));
  const asleep = (now: Date) => trialRecord([answering(2), silent(6)], reading(trialOn(6)), { previous: awake, now });
  assert.equal(driftExitCode(await asleep(at(HOUR / 2))), 0);
  const lapsed = await asleep(at(3 * HOUR));
  assert.deepEqual(lapsed.differences.map(({ carried, trial }) => [carried, trial]), [[true, undefined], [true, undefined]], "the old mark is not carried");
  assert.equal(driftExitCode(lapsed, { minAgeMs: OFF_BUILD_OVERDUE_MS }), 3);
});

test("A11-835: the job service still reads a trial box as off the manifest, so no ordinary job is given it", async () => {
  const record = await trialRecord([answering(2), answering(6, ON_TRIAL)], reading(trialOn(6)));
  assert.deepEqual(Object.keys(driftFrom(JSON.stringify(record))), [boxName(6)]);
});

test("A11-835: with `--record` a difference fails at 2 h and not before; a person's run fails at once", async () => {
  const off = [answering(2), answering(5, { edge: "157.0.1.1" })];
  const first = await recordOf(off);
  const young = await recordOf(off, { previous: first, now: at(OFF_BUILD_OVERDUE_MS - 1) });
  const old = await recordOf(off, { previous: young, now: at(OFF_BUILD_OVERDUE_MS) });
  const unit = (record: DriftRecord) => driftExitCode(record, { minAgeMs: OFF_BUILD_OVERDUE_MS });
  assert.deepEqual([unit(first), unit(young), unit(old)], [0, 0, 3]);
  assert.deepEqual([first, young, old].map((record) => driftExitCode(record)), [3, 3, 3]);
  assert.deepEqual(youngDriftLines(young, OFF_BUILD_OVERDUE_MS), ["1 difference(s) above began less than 2 h ago and do not fail this check yet"]);
  assert.deepEqual(youngDriftLines(old, OFF_BUILD_OVERDUE_MS), []);
});

test("A11-835: an unreadable manifest and a lost record fail the unit at once: a check that could not be made is not a young difference", async () => {
  const unreadable = driftRecordOf({ ...await read([answering(2)], () => { throw new Error("no manifest"); }), previous: null, freeze: null, now: NOW });
  const lost = await recordOf([answering(2), silent(9)], { previousUnreadable: true });
  for (const record of [unreadable, lost]) assert.equal(driftExitCode(record, { minAgeMs: OFF_BUILD_OVERDUE_MS }), 3);
});

test("A11-835: `since` starts again when a deploy moves the box's worker code, for the two fields a trial changes and for no other", async () => {
  const first = await trialRecord([answering(6, { ...ON_TRIAL, edge: "157.0.1.1" })], reading(trialOn(6)));
  const second = await trialRecord([answering(6, { code: "aaaaaaaaaaaaaaaa", nvda: TRIAL_NVDA, edge: "157.0.1.1" })], reading(trialOn(6)), { previous: first, now: at(5 * HOUR) });
  assert.deepEqual(second.differences.map(({ field, since }) => [field, since]),
    [["Edge", NOW.toISOString()], ["NVDA", at(5 * HOUR).toISOString()], ["Worker code", at(5 * HOUR).toISOString()]]);
  const same = await trialRecord([answering(6, ON_TRIAL)], reading(trialOn(6)), { previous: first, now: at(5 * HOUR) });
  assert.deepEqual(same.differences.map(({ since }) => since), [NOW.toISOString(), NOW.toISOString()], "negative control: the code did not move");
});

test("A11-835: a record from before `since` dates its differences by its run of differences, so known drift does not pass the first reading after it", () => {
  const old = { checkedAt: NOW.toISOString(), differences: [{ box: boxName(5), field: "Edge", has: "1", wants: "2", carried: false }] };
  assert.equal(parseDriftRecord(JSON.stringify({ ...old, firstSeenAt: at(-72 * HOUR).toISOString() }))?.differences[0]?.since, at(-72 * HOUR).toISOString());
  assert.equal(parseDriftRecord(JSON.stringify(old))?.differences[0]?.since, NOW.toISOString());
});

test("A11-835: a box put back from its trial and then asleep is not drift; one whose trial is still recorded is judged as before", async () => {
  const onTrial = await trialRecord([answering(2), answering(6, { ...ON_TRIAL, edge: "157.0.1.1" })], reading(trialOn(6)));
  const asleep = (trials: TrialReading) => trialRecord([answering(2), silent(6)], trials, { previous: onTrial, now: at(HOUR / 2) });
  assert.deepEqual((await asleep(reading())).differences.map(({ field }) => field), ["Edge"], "what the trial made is gone; the real difference stays");
  assert.deepEqual((await asleep(reading(trialOn(6)))).differences.map(({ field }) => field), ["Edge", "NVDA", "Worker code"]);
  const unread = await asleep({ trials: { unreadable: "x" }, jobsOf: () => [] });
  assert.equal(unread.differences.length, 3, "an unread trial file is not a put-back");
  const later = await trialRecord([answering(2), silent(6)], reading(), { previous: parseDriftRecord(JSON.stringify(unread)), now: at(HOUR) });
  assert.deepEqual(later.differences.map(({ field }) => field), ["Edge"], "nor does it, or a trial that lapsed first, hide the put-back that follows");
});

test("A11-835: an hour with an unreadable manifest does not restart the age of known drift", async () => {
  const off = [answering(2), answering(5, { edge: "157.0.1.1" })];
  const first = await recordOf(off);
  const blind = driftRecordOf({ ...await read(off, () => { throw new Error("no manifest"); }), previous: first, freeze: null, now: at(4 * HOUR) });
  assert.deepEqual(blind.differences.map(({ box, carried, since }) => [box, carried, since]), [[boxName(5), true, NOW.toISOString()]]);
  const after = await recordOf(off, { previous: blind, now: at(5 * HOUR) });
  assert.equal(driftExitCode(after, { minAgeMs: OFF_BUILD_OVERDUE_MS }), 3);
});

/** A named run looks its boxes up in the inventory: `ssh` fails at once and the control host is a documentation address, so no test reaches a machine. */
function withoutControlPlane(dir: string): Record<string, string> {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ssh"), "#!/bin/sh\nexit 255\n");
  chmodSync(join(bin, "ssh"), 0o755);
  return { PATH: `${bin}${delimiter}${process.env.PATH}`, A11Y_CONTROL_HOST: "192.0.2.1" };
}

test("A11-835: the program itself: a new difference passes with --record and fails without it", async () => {
  const expected = await readExpectedFleet();
  const dir = mkdtempSync(join(tmpdir(), "fleet-drift-main-"));
  try {
    const standIns = withoutControlPlane(dir);
    // One worker that nothing listens for, and a previous record that says it differs: carried, and as old as that record.
    const run = (flags: string[], hoursAgo: number) => {
      const checkedAt = new Date(Date.now() - hoursAgo * HOUR).toISOString();
      writeDriftRecord(join(dir, FLEET_DRIFT_PATH), { ...recordWith(null), checkedAt, expected,
        differences: [{ box: "127.0.0.1:9", field: "Edge", has: "1", wants: "2", carried: false, since: checkedAt }] });
      return spawnSync(process.execPath, [new URL("./fleet-drift.ts", import.meta.url).pathname, ...flags],
        { cwd: dir, encoding: "utf8", env: { ...process.env, ...standIns, A11Y_WORKERS: "http://127.0.0.1:9", A11Y_FLEET_LEASES_DIR: dir } });
    };
    const young = run(["--record"], 1);
    assert.equal(young.status, 4, `${young.stdout}${young.stderr}`);
    assert.match(young.stdout, /do not fail this check yet/);
    assert.equal(run(["--record"], 3).status, 3);
    assert.equal(run([], 1).status, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A11-951: the record names every box it set out to read, a silent one included, and keeps the names through the file", async () => {
  const t = booked();
  const { record } = await bookedRecord([answering(2), silent(3)], t.ledger);
  assert.deepEqual(record.asked, [boxName(2), boxName(3)]);
  assert.deepEqual(parseDriftRecord(JSON.stringify(record))?.asked, record.asked);
  t.done();
});

// --- A11-1255: a record only where the lease can be kept, and a named box's parked mark ------------------------------------------------------

const AS_ROOT = process.getuid?.() === 0;

test("A11-1255: the ledger's directory must be a directory this user can write, and asking creates nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-drift-ledger-"));
  try {
    assert.equal(ledgerDirRefusal(dir), null);
    assert.match(ledgerDirRefusal(join(dir, "absent")) ?? "", /ENOENT/);
    assert.equal(existsSync(join(dir, "absent")), false);
    writeFileSync(join(dir, "file"), "", { mode: 0o755 });
    assert.equal(ledgerDirRefusal(join(dir, "file")), "it is not a directory");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A11-1255: a directory this user cannot write is refused", { skip: AS_ROOT ? "root can write any directory" : false }, () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-drift-ledger-"));
  try {
    chmodSync(dir, 0o555);
    assert.match(ledgerDirRefusal(dir) ?? "", /EACCES/);
  } finally {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A11-1255: the program with --record and no ledger directory asks no box, writes no record and exits 2; without --record it still reads", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-drift-unkept-"));
  try {
    const ledger = join(dir, "no-ledger");
    const record = join(dir, FLEET_DRIFT_PATH);
    const standIns = withoutControlPlane(dir);
    const run = (flags: string[]) => spawnSync(process.execPath, [new URL("./fleet-drift.ts", import.meta.url).pathname, ...flags],
      { cwd: dir, encoding: "utf8", env: { ...process.env, ...standIns, A11Y_WORKERS: "http://127.0.0.1:9", A11Y_FLEET_LEASES_DIR: ledger } });

    const refused = run(["--record"]);
    assert.equal(refused.status, 2, `${refused.stdout}${refused.stderr}`);
    assert.equal(refused.stdout, "", "a reading prints its lines; none was taken");
    assert.match(refused.stderr, /--record refused: the lease ledger cannot be kept in .*no-ledger \(ENOENT.*control plane.*without --record.*a11y-fleet-drift\.service/);
    assert.equal(existsSync(record), false);
    assert.equal(existsSync(ledger), false);

    writeDriftRecord(record, recordWith(null));
    const before = readFileSync(record, "utf8");
    assert.equal(run(["--record"]).status, 2);
    assert.equal(readFileSync(record, "utf8"), before);

    const read = run([]);
    assert.match(read.stdout, /no box answered: nothing was compared/, read.stderr);
    assert.notEqual(read.status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const PARKED = { since: "2026-10-01", reason: "no wake" };
const INVENTORIED = [{ name: boxName(2), url: "http://192.0.2.2:8765" }, { name: boxName(3), url: "http://192.0.2.3:8765", parked: PARKED }];
const NAMED = "http://192.0.2.2:8765,http://192.0.2.3:8765/,http://192.0.2.4:8765";
const NO_LOCAL_INVENTORY = join(tmpdir(), "a11-1255-no-such-inventory.yml");

function withNamedWorkers<T>(named: string, body: () => T): T {
  const before = process.env.A11Y_WORKERS;
  process.env.A11Y_WORKERS = named;
  try {
    return body();
  } finally {
    if (before === undefined) delete process.env.A11Y_WORKERS;
    else process.env.A11Y_WORKERS = before;
  }
}

function readNamed({ inventory = NO_LOCAL_INVENTORY, refusal = null }: { inventory?: string; refusal?: string | null } = {}) {
  const warned: string[] = [];
  const workers = withNamedWorkers(NAMED, () => workersToRead({ inventory, warn: (line) => warned.push(line),
    readFleet: () => (refusal === null ? { workers: INVENTORIED, refusal } : { workers: [], refusal }) }));
  return { workers, warned };
}

test("A11-1255: a named box takes its inventory name and parked mark, and an address the inventory does not list is kept as named", () => {
  const { workers, warned } = readNamed();
  assert.deepEqual(workers, [
    { name: boxName(2), url: "http://192.0.2.2:8765" },
    { name: boxName(3), url: "http://192.0.2.3:8765", parked: PARKED },
    { name: "192.0.2.4:8765", url: "http://192.0.2.4:8765" },
  ]);
  assert.deepEqual(warned, []);
});

test("A11-1255: a named parked box is not probed and is in `parked`", async () => {
  const probed: string[] = [];
  const { record } = await bookedReading({ workers: readNamed().workers, ledger: null, previous: previousRecordOf(null), freeze: null, now: NOW,
    deps: { expected: () => EXPECTED, probe: async (worker) => { probed.push(worker.name); return { ...worker, reachable: false, error: "x" }; } } });
  assert.deepEqual(probed, [boxName(2), "192.0.2.4:8765"]);
  assert.deepEqual(record.parked, [boxName(3)]);
});

test("A11-1255: this host's inventory is the one read when it has one", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-drift-inventory-"));
  try {
    const inventory = join(dir, "inventory.yml");
    writeFileSync(inventory, "all:\n  children:\n    a11y_workers:\n      hosts:\n        a11y-worker-9:\n          ansible_host: 192.0.2.4\n");
    const { workers } = readNamed({ inventory });
    assert.deepEqual(workers.map(({ name }) => name), ["192.0.2.2:8765", "192.0.2.3:8765", "a11y-worker-9"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A11-1255: a run that names no box reads this host's inventory, and asks the control plane only when it has none", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-drift-unnamed-"));
  try {
    const inventory = join(dir, "inventory.yml");
    writeFileSync(inventory, "all:\n  children:\n    a11y_workers:\n      hosts:\n        a11y-worker-9:\n          ansible_host: 192.0.2.9\n");
    const readFleet = () => ({ workers: INVENTORIED, refusal: null });
    withNamedWorkers("", () => {
      assert.deepEqual(workersToRead({ inventory, readFleet }), [{ name: boxName(9), url: "http://192.0.2.9:8765" }]);
      assert.deepEqual(workersToRead({ inventory: NO_LOCAL_INVENTORY, readFleet }).map(({ url }) => url), INVENTORIED.map(({ url }) => url));
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A11-1255: an inventory that cannot be read leaves the named boxes as they are, and says that once with the reason", () => {
  const { workers, warned } = readNamed({ refusal: "the control plane could not be reached (timeout)" });
  assert.deepEqual(workers.map(({ name }) => name), ["192.0.2.2:8765", "192.0.2.3:8765", "192.0.2.4:8765"]);
  assert.equal(warned.length, 1);
  assert.match(warned[0]!, /parked marks of the named boxes could not be checked.*could not be reached \(timeout\)/);
  const thrown: string[] = [];
  const kept = withNamedWorkers(NAMED, () => workersToRead({ inventory: NO_LOCAL_INVENTORY, warn: (line) => thrown.push(line), readFleet: () => { throw new Error("no key"); } }));
  assert.equal(kept.length, 3);
  assert.match(thrown.join(), /no key/);
});
