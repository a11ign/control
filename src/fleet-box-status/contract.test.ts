/**
 * THE BOARD'S READING OF `fleet status --json` (A11-784, HEY-209). `boxRecordOf` and its helpers are COPIED from `agent-org` `src/ticket-mode/fleet-boxes/record.ts` at v0.423.3,
 * with `parsedStatus` from `src/ticket-mode/wait-on/wait-read.ts`, types removed. The client's real output goes through it. A change to the board's reader is a change to this copy.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { statusCommand } from "./command.ts";
import { boxStatusOf } from "./remote.ts";
import { failedUnitAlerts } from "../failed-units/failed-units.ts";
import { copiesOnMain, copyAt } from "../checkout-follow/copies.fixture.ts";
import type { Checks, Reading } from "./remote.ts";
import type { DriftRecord } from "../fleet-drift.ts";
import { OFF_BUILD_OVERDUE_MS } from "../fleet-since.ts";
import type { FreezeDay, MissWhy } from "../fleet-leases/freeze-day.ts";

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const boxOf = (value: unknown): string | null => {
  if (typeof value === "string") return value.trim() === "" ? null : value.trim();
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? String(value) : null;
};
const sinceOf = (value: unknown): number | null => {
  const ms = typeof value === "string" ? Date.parse(value) : value;
  return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? ms : null;
};
const conditionOf = (value: unknown): "unreachable" | "off-build" | null => (value === "unreachable" || value === "off-build" ? value : null);
const parseOrUndefined = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };
function parsedStatus(text: string): unknown {
  const start = text.search(/^\{/m);
  return parseOrUndefined(text) ?? (start < 0 ? undefined : parseOrUndefined(text.slice(start)));
}
function alertOf(entry: unknown) {
  if (!isObject(entry)) return null;
  const box = boxOf(entry.box);
  const condition = conditionOf(entry.condition);
  const since = sinceOf(entry.since);
  return box === null || condition === null || since === null ? null : { box, condition, since };
}
function boxRecordOf(text: string) {
  const status = parsedStatus(text);
  if (!isObject(status)) return "not-json";
  if (!Array.isArray(status.boxAlerts)) return "no-box-alerts";
  const read = status.boxAlerts.map((entry: unknown) => ({ entry, alert: alertOf(entry) }));
  return { alerts: read.flatMap(({ alert }) => (alert === null ? [] : [alert])), skipped: read.filter(({ alert }) => alert === null).map(({ entry }) => JSON.stringify(entry)) };
}

const T0 = Date.UTC(2026, 11, 20, 0, 0, 0);
const NOW = new Date(T0 + 30 * 3_600_000);
/** The remote half's answer when control's own copies are on `main`. */
const statusOf = (given: Reading, now: Date, checks: Checks = { freeze: null, drift: null }) => boxStatusOf(given, now, checks, copiesOnMain(now));
const overdue = [
  { box: "a11y-worker-2", kind: "unreachable" as const, since: new Date(T0).toISOString(), hours: 30, action: "x" },
  { box: "a11y-worker-9", kind: "off-build" as const, since: new Date(T0 + 3_600_000).toISOString(), hours: 29, action: "y" },
];
const reading = (list: typeof overdue): Reading => ({ since: { sweptAt: NOW.toISOString(), unread: null, overdue: list }, drift: { unreadable: null, differences: [] }, parked: [], trials: [], trialsUnread: null });

/** What `fleet status --json` prints: the remote half's answer through the client. */
function printed(list: typeof overdue): string {
  const remote = statusOf(reading(list), NOW);
  let out = "";
  const code = statusCommand(["--json"], { call: () => ({ reached: true, code: remote.code, stdout: remote.stdout, stderr: remote.stderr }), out: (t) => { out += t; }, err: () => {} });
  assert.equal(code, 0);
  return out;
}

test("the board reads both conditions, skips nothing, and gets the since time in ms", () => {
  const record = boxRecordOf(printed(overdue));
  assert.ok(typeof record === "object");
  assert.deepEqual(record.skipped, []);
  assert.deepEqual(record.alerts, [
    { box: "a11y-worker-2", condition: "unreachable", since: T0 },
    { box: "a11y-worker-9", condition: "off-build", since: T0 + 3_600_000 },
  ]);
});

test("an empty list reads as no alerts, not as no-box-alerts", () => {
  assert.deepEqual(boxRecordOf(printed([])), { alerts: [], skipped: [] });
});

test("positive control: the reader refuses a renamed field", () => {
  const renamed = printed(overdue).replace('"boxAlerts"', '"boxes"');
  assert.equal(boxRecordOf(renamed), "no-box-alerts");
  const entry = printed(overdue).replace(/"condition"/g, '"kind"');
  assert.equal((boxRecordOf(entry) as { skipped: string[] }).skipped.length, 2);
});

test("A11-825: the board ignores the parked list, and the client prints one line per parked box", () => {
  const parked = [{ box: "a11y-worker-2", since: "2026-12-22", reason: "no answer to Wake on LAN", answering: false }];
  const remote = statusOf({ ...reading([]), parked }, NOW);
  assert.deepEqual(boxRecordOf(remote.stdout), { alerts: [], skipped: [] });
  let out = "";
  statusCommand([], { call: () => ({ reached: true, code: 0, stdout: remote.stdout, stderr: "" }), out: (t) => { out += t; }, err: () => {} });
  assert.match(out, /^a11y-worker-2 {2}parked since 2026-12-22: no answer to Wake on LAN$/m);
});

test("A11-835: the board ignores the trials, and the client prints one TRIAL line per box, or why they could not be read", () => {
  const since = new Date(T0).toISOString();
  const trial = { box: "a11y-worker-16", owner: "A11-813", release: "r@0.26.0", startedAt: since, owned: true, unownedSince: null, lastSeen: since, orphaned: false };
  const table = (answer: Partial<Reading>) => {
    const remote = statusOf({ ...reading([]), ...answer }, NOW);
    assert.deepEqual(boxRecordOf(remote.stdout), { alerts: [], skipped: [] });
    let out = "";
    statusCommand([], { call: () => ({ reached: true, code: 0, stdout: remote.stdout, stderr: "" }), out: (t) => { out += t; }, err: () => {} });
    return out;
  };
  assert.match(table({ trials: [trial] }), /^TRIAL a11y-worker-16: r@0\.26\.0 for A11-813 since /m);
  assert.match(table({ trialsUnread: "not JSON" }), /^TRIAL records unread: not JSON$/m);
});

// ---- A11-835: each failure of the freeze and of the drift check is one item ---------------------------------------------------------------------------

const BOX = "a11y-worker-16";
const SINCE = new Date(NOW.getTime() - OFF_BUILD_OVERDUE_MS).toISOString();
const SINCE_LONG_AGO = new Date(T0).toISOString();
const missedDay = (why: MissWhy, box = BOX): FreezeDay => ({ day: "2026-12-21", startedAt: SINCE, checkedAt: SINCE, frozen: [], putBack: {}, putBackTally: { since: "2026-12-21", levers: {} }, unreachable: [], failed: [],
  leased: {}, unfinished: {}, parked: [], missed: { [box]: { why, reason: "said why", since: SINCE } } });
const driftOf = (over: { since?: string; trial?: string } = {}): DriftRecord => ({ checkedAt: NOW.toISOString(), firstSeenAt: SINCE, expected: null, unreadable: null, reachable: 1, total: 1, unreachable: [],
  differences: [{ box: BOX, field: "Edge", has: "157", wants: "156", carried: false, since: SINCE, ...over }], freeze: null, carryLost: [], skipped: {}, asked: [], parked: [], trialBoxes: [], trialRefusals: [] });
const live = (differences: Reading["drift"]["differences"], list: typeof overdue = []): Reading => ({ ...reading(list), drift: { unreadable: null, differences } });
const EDGE = { box: `${BOX}  192.0.2.16`, field: "Edge" as const };
/** What the board makes of a reading and the two checks' records. */
const boardReads = (given: Reading, checks: Partial<Checks>) => boxRecordOf(statusOf(given, NOW, { freeze: null, drift: null, ...checks }).stdout);
const one = (condition: string, box = BOX) => ({ alerts: [{ box, condition, since: Date.parse(SINCE) }], skipped: [] });
const NONE = { alerts: [], skipped: [] };

for (const [why, condition] of [["not-reached", "unreachable"], ["not-held", "off-build"], ["never-free", "off-build"], ["no-verdict", "off-build"]] as const) {
  test(`A11-835: a box the freeze missed as ${why} is one ${condition} item`, () => {
    assert.deepEqual(boardReads(live([]), { freeze: missedDay(why) }), one(condition));
  });
}

test("A11-835: a difference the drift check has seen for 2 h is one item, while the live reading still shows it and no trial excuses it", () => {
  assert.deepEqual(boardReads(live([EDGE]), { drift: driftOf() }), one("off-build"));
  assert.deepEqual(boardReads(live([]), { drift: driftOf() }), NONE, "it is gone");
  assert.deepEqual(boardReads(live([{ ...EDGE, field: "NVDA" }]), { drift: driftOf() }), NONE, "another field differs now, and its own 2 h count");
  assert.deepEqual(boardReads(live([EDGE]), { drift: driftOf({ since: new Date(Date.parse(SINCE) + 1).toISOString() }) }), NONE, "it is under 2 h old");
  assert.deepEqual(boardReads(live([EDGE]), { drift: driftOf({ trial: "A11-813" }) }), NONE, "it was a trial's at the hourly reading");
  assert.deepEqual(boardReads(live([{ ...EDGE, trial: "A11-813" }]), { drift: driftOf() }), NONE, "it is a trial's now");
});

test("A11-835: a box that fails every check is one item, and a parked box is none", () => {
  const failing = { freeze: missedDay("not-held"), drift: driftOf() };
  const swept = [{ box: BOX, kind: "off-build" as const, since: SINCE, hours: 2, action: "converge" }] as unknown as typeof overdue;
  assert.deepEqual(boardReads(live([EDGE], swept), failing), one("off-build"));
  assert.deepEqual(boardReads(live([EDGE]), failing), one("off-build"));
  const parked = [{ box: BOX, since: "2026-12-22", reason: "kept off", answering: false }];
  assert.deepEqual(boardReads({ ...live([EDGE]), parked }, failing), NONE);
});

test("A11-835: each alert says which check failed and why, beside what the board reads", () => {
  const alerts = (given: Reading, checks: Partial<Checks>) => JSON.parse(statusOf(given, NOW, { freeze: null, drift: null, ...checks }).stdout).boxAlerts.map(({ check, reason }: { check: string; reason: string }) => [check, reason]);
  assert.deepEqual(alerts(live([], overdue.slice(0, 1)), { freeze: missedDay("never-free") }), [["sweep", "x"], ["freeze", "not frozen: said why"]]);
  assert.deepEqual(alerts(live([EDGE]), { drift: driftOf() }), [["drift", "a11y-worker-16 Edge has 157, the manifest wants 156"]]);
});

test("A11-839: the board reads one item for each copy of control that is stale or broken, and none for one that is not", () => {
  const behind = copyAt(NOW, { behindSince: SINCE_LONG_AGO }, "control-machine:/root/fleet-jobs");
  const broken = { ...reading([]), drift: { unreadable: "0.23.11 is installed here", differences: [] } };
  const control = { ...copyAt(NOW), pinsChangedAt: SINCE };
  const read = (given: Reading, copies: Parameters<typeof boxStatusOf>[3]) => boxRecordOf(boxStatusOf(given, NOW, { freeze: null, drift: null }, copies).stdout);
  assert.deepEqual(read(broken, { control, jobs: behind }), { skipped: [], alerts: [
    { box: "control-machine:/root/control", condition: "off-build", since: Date.parse(SINCE) },
    { box: "control-machine:/root/fleet-jobs", condition: "off-build", since: Date.parse(SINCE_LONG_AGO) },
  ] });
  assert.deepEqual(read(reading([]), copiesOnMain(NOW)), NONE);
});

test("A11-1248: the board reads the entry of a failed control-plane unit", () => {
  const units = failedUnitAlerts({ now: NOW, ask: () => { throw new Error("no systemd"); } });
  const printedWith = statusOf(reading([]), NOW, { freeze: null, drift: null, units }).stdout;
  assert.deepEqual(boxRecordOf(printedWith), { skipped: [], alerts: [{ box: "control-machine:a11y-gate-heartbeat.service", condition: "off-build", since: NOW.getTime() }] });
});
