/**
 * A11-735: the record of how long each box has been unreachable or ready but off the manifest, and the lines `fleet:status` prints from it.
 * Every test drives the real pure functions over invented readings; nothing reaches a box.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { advanceSince, overdueOf, sinceLines, readSinceLive, parseSinceRecord, sinceReport, sinceReportLines,
  UNREACHABLE_OVERDUE_MS, OFF_BUILD_OVERDUE_MS, SWEEP_STALE_MS, SINCE_RECORD_PATH, SINCE_ABSENT } from "./fleet-since.ts";
import type { SinceReading, SinceRecord } from "./fleet-since.ts";

const T0 = new Date("2026-12-19T00:00:00.000Z");
const after = (ms: number): Date => new Date(T0.getTime() + ms);
const HOUR = 3_600_000;

const reading = (rows: Record<string, string>, differences: { box: string; field: "Windows" | "Edge" | "NVDA" | "Worker code" | "Display"; }[] = [], unreadable: string | null = null): SinceReading =>
  ({ rows: Object.entries(rows).map(([name, state]) => ({ name: `${name}  192.0.2.9`, state })), drift: { unreadable, differences } });

test("unreachableSince: first seen is now, carried while it lasts, cleared the moment the box answers in any state", () => {
  const first = advanceSince(null, reading({ "a11y-worker-3": "unreachable" }), T0);
  assert.equal(first.boxes["a11y-worker-3"]?.unreachableSince, T0.toISOString());
  const carried = advanceSince(first, reading({ "a11y-worker-3": "unreachable" }), after(30 * HOUR));
  assert.equal(carried.boxes["a11y-worker-3"]?.unreachableSince, T0.toISOString());
  for (const state of ["ready", "busy", "warming"]) {
    assert.equal(advanceSince(carried, reading({ "a11y-worker-3": state }), after(31 * HOUR)).boxes["a11y-worker-3"]?.unreachableSince, null, state);
  }
});

test("offBuildSince: first seen, carried, cleared when the box is ready and on the manifest", () => {
  const diff = [{ box: "a11y-worker-12", field: "Worker code" as const }, { box: "a11y-worker-12", field: "Edge" as const }];
  const first = advanceSince(null, reading({ "a11y-worker-12": "ready" }, diff), T0);
  assert.equal(first.boxes["a11y-worker-12"]?.offBuildSince, T0.toISOString());
  assert.deepEqual(first.boxes["a11y-worker-12"]?.offBuildFields, ["Edge", "Worker code"]);
  const carried = advanceSince(first, reading({ "a11y-worker-12": "ready" }, diff), after(3 * HOUR));
  assert.equal(carried.boxes["a11y-worker-12"]?.offBuildSince, T0.toISOString());
  assert.equal(advanceSince(carried, reading({ "a11y-worker-12": "ready" }), after(4 * HOUR)).boxes["a11y-worker-12"]?.offBuildSince, null);
});

test("the carry rule: an off-build box that goes unreachable (or busy) keeps its offBuildSince and fields, and loses them once it answers ready on the manifest", () => {
  const first = advanceSince(null, reading({ "a11y-worker-12": "ready" }, [{ box: "a11y-worker-12", field: "NVDA" }]), T0);
  for (const state of ["unreachable", "busy", "warming"]) {
    const slept = advanceSince(first, reading({ "a11y-worker-12": state }), after(8 * HOUR));
    assert.equal(slept.boxes["a11y-worker-12"]?.offBuildSince, T0.toISOString(), state);
    assert.deepEqual(slept.boxes["a11y-worker-12"]?.offBuildFields, ["NVDA"], state);
  }
  const slept = advanceSince(first, reading({ "a11y-worker-12": "unreachable" }), after(8 * HOUR));
  assert.equal(advanceSince(slept, reading({ "a11y-worker-12": "ready" }), after(9 * HOUR)).boxes["a11y-worker-12"]?.offBuildSince, null);
});

test("no comparison: an unreadable manifest sets no off-build time on a box that had none, and a box that had one reads as not compared", () => {
  const unreadable = "deploy-pins.json is missing";
  assert.equal(advanceSince(null, reading({ "a11y-worker-2": "ready" }, [], unreadable), T0).boxes["a11y-worker-2"]?.offBuildSince, null);
  const had = advanceSince(null, reading({ "a11y-worker-2": "ready" }, [{ box: "a11y-worker-2", field: "Edge" }]), T0);
  assert.equal(advanceSince(had, reading({ "a11y-worker-2": "ready" }, [], unreadable), after(HOUR)).boxes["a11y-worker-2"]?.offBuildSince, null);
});

test("a box that left the inventory drops out of the record", () => {
  const first = advanceSince(null, reading({ "a11y-worker-2": "unreachable", "a11y-worker-3": "ready" }), T0);
  assert.deepEqual(Object.keys(advanceSince(first, reading({ "a11y-worker-3": "ready" }), after(HOUR)).boxes), ["a11y-worker-3"]);
});

const recordOf = (boxes: SinceRecord["boxes"], sweptAt = T0.toISOString()): SinceRecord => ({ version: 1, sweptAt, boxes });
const never = { offBuildSince: null, offBuildFields: [] as never[] };

test("thresholds: 24 h unreachable and 2 h off-build are strict, one just under and one just over", () => {
  const record = recordOf({ "a11y-worker-3": { unreachableSince: T0.toISOString(), ...never }, "a11y-worker-12": { unreachableSince: null, offBuildSince: T0.toISOString(), offBuildFields: ["Edge"] } });
  const live = reading({ "a11y-worker-3": "unreachable", "a11y-worker-12": "ready" }, [{ box: "a11y-worker-12", field: "Edge" }]);
  assert.deepEqual(overdueOf(record, live, after(OFF_BUILD_OVERDUE_MS)), [], "exactly 2 h is not over");
  assert.deepEqual(overdueOf(record, live, after(OFF_BUILD_OVERDUE_MS + 1)).map((o) => `${o.box} ${o.kind}`), ["a11y-worker-12 off-build"]);
  assert.deepEqual(overdueOf(record, live, after(UNREACHABLE_OVERDUE_MS)).map((o) => o.kind), ["off-build"], "exactly 24 h is not over");
  const over = overdueOf(record, live, after(UNREACHABLE_OVERDUE_MS + 1));
  assert.deepEqual(over.map((o) => `${o.box} ${o.kind} ${o.hours}`), ["a11y-worker-3 unreachable 24", "a11y-worker-12 off-build 24"]);
});

test("a live reading overrides the record: unreachable for 3 days in the record, answering now, has no line", () => {
  const record = recordOf({ "a11y-worker-3": { unreachableSince: new Date(T0.getTime() - 72 * HOUR).toISOString(), ...never } });
  assert.equal(overdueOf(record, reading({ "a11y-worker-3": "unreachable" }), T0).length, 1, "negative control: silent now, a line");
  for (const state of ["ready", "busy", "warming"]) assert.deepEqual(overdueOf(record, reading({ "a11y-worker-3": state }), T0), [], state);
});

test("an unreachable box gets only the unreachable line, even with an off-build time carried; a busy box is not named off-build", () => {
  const long = new Date(T0.getTime() - 72 * HOUR).toISOString();
  const record = recordOf({ "a11y-worker-5": { unreachableSince: long, offBuildSince: long, offBuildFields: ["Edge"] }, "a11y-worker-6": { unreachableSince: null, offBuildSince: long, offBuildFields: ["Edge"] } });
  const over = overdueOf(record, reading({ "a11y-worker-5": "unreachable", "a11y-worker-6": "busy" }, [{ box: "a11y-worker-6", field: "Edge" }]), T0);
  assert.deepEqual(over.map((o) => `${o.box} ${o.kind}`), ["a11y-worker-5 unreachable"]);
});

test("the action names the right command per field, each once, and the unreachable action is power/network", () => {
  const long = new Date(T0.getTime() - 5 * HOUR).toISOString();
  const fields = (list: ("Windows" | "Edge" | "NVDA" | "Worker code" | "Display")[]) => {
    const record = recordOf({ "a11y-worker-12": { unreachableSince: null, offBuildSince: long, offBuildFields: list } });
    return overdueOf(record, reading({ "a11y-worker-12": "ready" }, list.map((field) => ({ box: "a11y-worker-12", field }))), T0)[0]?.action;
  };
  assert.match(fields(["Worker code"]) ?? "", /^converge: pnpm run fleet:deploy/);
  assert.match(fields(["Edge"]) ?? "", /^converge: pnpm run fleet:provision/);
  assert.match(fields(["Windows"]) ?? "", /^converge: pnpm run fleet:patch/);
  assert.equal(fields(["Display"]), "converge: pnpm run fleet:provision -- --limit=a11y-worker-12", "A11-762: a box on the wrong display is put back by provisioning that box alone");
  assert.equal(fields(["Edge", "Display"]), "converge: pnpm run fleet:provision (across the whole fleet)", "a fleet-wide provision already lays the display, so the per-box command is not said beside it");
  assert.equal(fields(["Windows", "Display"]), "converge: pnpm run fleet:patch (across the whole fleet); pnpm run fleet:provision -- --limit=a11y-worker-12");
  assert.equal(fields(["Edge", "NVDA"]), "converge: pnpm run fleet:provision (across the whole fleet)");
  assert.match(fields(["Worker code", "Windows"]) ?? "", /fleet:patch; pnpm run fleet:deploy/);
  const silent = recordOf({ "a11y-worker-3": { unreachableSince: new Date(T0.getTime() - 53 * HOUR).toISOString(), ...never } });
  assert.match(overdueOf(silent, reading({ "a11y-worker-3": "unreachable" }), T0)[0]?.action ?? "", /^power\/network: /);
});

test("sinceLines: one line per overdue box, and a stale record gives the stale line", () => {
  const since = new Date(T0.getTime() - 53 * HOUR).toISOString();
  const record = recordOf({ "a11y-worker-3": { unreachableSince: since, ...never } });
  const overdue = overdueOf(record, reading({ "a11y-worker-3": "unreachable" }), T0);
  assert.deepEqual(sinceLines(overdue, record, T0), [`a11y-worker-3  unreachable 53 h (since ${since.slice(0, 16)}Z) -- ${overdue[0]?.action}`]);
  assert.deepEqual(sinceLines([], record, after(SWEEP_STALE_MS)), [], "exactly 26 h is not stale");
  const stale = sinceLines([], record, after(SWEEP_STALE_MS + HOUR));
  assert.match(stale[0] ?? "", /^sweep record is 27 h old: a11y-fleet-sweep\.timer is not running \(systemctl list-timers a11y-fleet-sweep\.timer/);
});

test("the record holds no address", () => {
  const record = advanceSince(null, reading({ "a11y-worker-3": "unreachable", "a11y-worker-12": "ready" }, [{ box: "a11y-worker-12", field: "Edge" }]), T0);
  assert.doesNotMatch(JSON.stringify(record), /192\.0\.2|http|:8765/);
});

test("readSinceLive: a record reads back; only the absent-file sentinel is missing; an empty answer, non-JSON, a wrong version and a throwing transport are unreadable", () => {
  const record = advanceSince(null, reading({ "a11y-worker-3": "unreachable" }), T0);
  const seen: string[] = [];
  const ok = readSinceLive((command) => { seen.push(command); return JSON.stringify(record); });
  assert.deepEqual(ok, { record });
  assert.match(seen[0] ?? "", new RegExp(`cat ${SINCE_RECORD_PATH}`));
  assert.match(seen[0] ?? "", new RegExp(SINCE_ABSENT));
  assert.deepEqual(readSinceLive(() => `${SINCE_ABSENT}\n`), { missing: true });
  const empty = readSinceLive(() => "");
  assert.ok("unreadable" in empty && /empty/.test(empty.unreadable), "an existing zero-byte record is unreadable, not a first run");
  assert.ok("unreadable" in readSinceLive(() => "\n"));
  assert.ok("unreadable" in readSinceLive(() => "not json {"));
  assert.ok("unreadable" in readSinceLive(() => JSON.stringify({ ...record, version: 2 })));
  assert.ok("unreadable" in readSinceLive(() => JSON.stringify({ version: 1, sweptAt: "x", boxes: {} })));
  const bogus = { ...record, boxes: { "a11y-worker-3": { unreachableSince: null, offBuildSince: T0.toISOString(), offBuildFields: ["bogus"] } } };
  assert.ok("unreadable" in readSinceLive(() => JSON.stringify(bogus)), "an unknown field name is a corrupt record, not an empty field list");
  assert.ok("record" in readSinceLive(() => JSON.stringify({ ...bogus, boxes: { "a11y-worker-3": { ...bogus.boxes["a11y-worker-3"], offBuildFields: ["Edge"] } } })), "negative control: a known field reads");
  const thrown = readSinceLive(() => { throw new Error("ssh: connect timed out"); });
  assert.ok("unreadable" in thrown && /timed out/.test(thrown.unreadable));
  assert.ok("unreadable" in readSinceLive(() => "", "/var/lib/x; rm -rf /"), "a path that is not plain is refused");
});

test("sinceReport: a failed read is named, never an empty record that looks healthy", () => {
  const live = reading({ "a11y-worker-3": "unreachable" });
  const missing = sinceReport({ missing: true }, live, T0);
  assert.deepEqual(missing, { sweptAt: null, boxes: {}, overdue: [], unread: "no sweep has run yet (a11y-fleet-sweep.timer)" });
  assert.deepEqual(sinceReportLines(missing, T0), ["since: no sweep has run yet (a11y-fleet-sweep.timer)"]);
  assert.equal(sinceReport(parseSinceRecord("{"), live, T0).unread?.startsWith("the sweep record is not JSON"), true);
  const record = recordOf({ "a11y-worker-3": { unreachableSince: new Date(T0.getTime() - 30 * HOUR).toISOString(), ...never } });
  const ok = sinceReport({ record }, live, T0);
  assert.equal(ok.unread, null);
  assert.equal(ok.overdue.length, 1);
  assert.equal(sinceReportLines(ok, T0).length, 1);
});

// ---- A11-1218: when the sweep's own wake of a box failed ----

const silentBox = reading({ "a11y-worker-3": "unreachable" });
const sweepWake = (failed: boolean, at = T0) => ({ at, results: [{ name: "a11y-worker-3", failed }] });
const wakeFailedAtOf = (record: SinceRecord) => record.boxes["a11y-worker-3"]?.wakeFailedAt;

test("wakeFailedAt: set by a failed wake, carried while the box is not woken, cleared by a worked wake and by an answer", () => {
  const failed = advanceSince(null, silentBox, after(HOUR), sweepWake(true, T0));
  assert.equal(wakeFailedAtOf(failed), T0.toISOString(), "the wake's time, not the reading's");
  assert.equal(wakeFailedAtOf(advanceSince(failed, silentBox, after(2 * HOUR))), T0.toISOString());
  assert.equal(wakeFailedAtOf(advanceSince(failed, silentBox, after(2 * HOUR), { at: after(2 * HOUR), results: [{ name: "a11y-worker-4", failed: false }] })), T0.toISOString());
  assert.equal(wakeFailedAtOf(advanceSince(failed, silentBox, after(2 * HOUR), sweepWake(true, after(2 * HOUR)))), after(2 * HOUR).toISOString());
  assert.equal("wakeFailedAt" in advanceSince(failed, silentBox, after(2 * HOUR), sweepWake(false)).boxes["a11y-worker-3"]!, false);
  const answered = advanceSince(failed, reading({ "a11y-worker-3": "ready" }), after(2 * HOUR));
  assert.equal("wakeFailedAt" in answered.boxes["a11y-worker-3"]!, false);
  assert.equal("wakeFailedAt" in advanceSince(null, silentBox, T0).boxes["a11y-worker-3"]!, false, "no wake, no field");
});

test("wakeFailedAt reads back from the written record; a record without it reads; one that is not a time is refused", () => {
  for (const record of [advanceSince(null, silentBox, T0, sweepWake(true)), advanceSince(null, silentBox, T0)]) {
    assert.deepEqual(parseSinceRecord(JSON.stringify(record)), { record });
  }
  const bad = advanceSince(null, silentBox, T0);
  for (const wakeFailedAt of ["yesterday", null, 7]) {
    const text = JSON.stringify({ ...bad, boxes: { "a11y-worker-3": { ...bad.boxes["a11y-worker-3"], wakeFailedAt } } });
    assert.ok("unreadable" in parseSinceRecord(text), String(wakeFailedAt));
  }
});
