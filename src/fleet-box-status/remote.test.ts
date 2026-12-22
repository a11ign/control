/** The remote half of `fleet status` (A11-784): `boxAlerts` from the sweep's record, crossed with a live reading by the same `overdueOf` `fleet:status` uses. */
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { SWEEP_STALE_MS, OFF_BUILD_OVERDUE_MS, UNREACHABLE_ACTION, UNREACHABLE_OVERDUE_MS, sinceReport } from "../fleet-since.ts";
import type { SinceRead, SinceRecord } from "../fleet-since.ts";
import { JobStore } from "../fleet-jobs/store.ts";
import { boxStatusOf, readChecks, readLive, remote } from "./remote.ts";
import { FREEZE_DAY_STALE_MS } from "../fleet-leases/freeze-day.ts";
import type { FreezeDay } from "../fleet-leases/freeze-day.ts";
import type { Reading } from "./remote.ts";

const T0 = new Date(Date.UTC(2026, 11, 20, 0, 0, 0));
const after = (ms: number) => new Date(T0.getTime() + ms);
const HOUR = 3_600_000;
const never = { offBuildSince: null, offBuildFields: [] as never[] };

/** A reading as `fleetStatus` builds it: the record's `since` report over the live rows and drift. */
function reading(read: SinceRead, states: Record<string, string>, { differences = [], unreadable = null, now = after(0) }: { differences?: { box: string; field: "Edge" }[]; unreadable?: string | null; now?: Date } = {}): Reading {
  const live = { rows: Object.entries(states).map(([name, state]) => ({ name, state })), drift: { unreadable, differences } };
  return { since: sinceReport(read, live, now), drift: { unreadable, differences }, parked: [], trials: [], trialsUnread: null };
}
const recordOf = (boxes: SinceRecord["boxes"], sweptAt = T0): SinceRead => ({ record: { version: 1, sweptAt: sweptAt.toISOString(), boxes } });
const alertsAt = (r: Reading, now: Date) => JSON.parse(boxStatusOf(r, now).stdout).boxAlerts as { box: string; condition: string; since: string }[];

test("24 h unreachable and 2 h off the build: over and under both thresholds", () => {
  const boxes: SinceRecord["boxes"] = {
    "a11y-worker-3": { unreachableSince: T0.toISOString(), ...never },
    "a11y-worker-12": { unreachableSince: null, offBuildSince: T0.toISOString(), offBuildFields: ["Edge"] },
  };
  const states = { "a11y-worker-3": "unreachable", "a11y-worker-12": "ready" };
  const diff = [{ box: "a11y-worker-12", field: "Edge" as const }];
  const at = (ms: number) => { const now = after(ms); return alertsAt(reading(recordOf(boxes, now), states, { differences: diff, now }), now).map((a) => `${a.box} ${a.condition}`); };
  assert.deepEqual(at(OFF_BUILD_OVERDUE_MS), []);
  assert.deepEqual(at(OFF_BUILD_OVERDUE_MS + 1), ["a11y-worker-12 off-build"]);
  assert.deepEqual(at(UNREACHABLE_OVERDUE_MS), ["a11y-worker-12 off-build"]);
  assert.deepEqual(at(UNREACHABLE_OVERDUE_MS + 1), ["a11y-worker-3 unreachable", "a11y-worker-12 off-build"]);
});

test("a box that is unreachable and also carries an off-build time is listed once, as unreachable", () => {
  const now = after(30 * HOUR);
  const boxes: SinceRecord["boxes"] = { "a11y-worker-2": { unreachableSince: T0.toISOString(), offBuildSince: T0.toISOString(), offBuildFields: ["NVDA"] } };
  const alerts = alertsAt(reading(recordOf(boxes, now), { "a11y-worker-2": "unreachable" }, { now }), now);
  assert.deepEqual(alerts, [{ box: "a11y-worker-2", condition: "unreachable", since: T0.toISOString(), check: "sweep", reason: UNREACHABLE_ACTION }]);
});

test("a box that has recovered is not listed", () => {
  const now = after(30 * HOUR);
  const boxes: SinceRecord["boxes"] = { "a11y-worker-2": { unreachableSince: T0.toISOString(), ...never } };
  assert.deepEqual(alertsAt(reading(recordOf(boxes, now), { "a11y-worker-2": "ready" }, { now }), now), []);
});

test("the answer carries the read time and the sweep's time, and no address", () => {
  const now = after(30 * HOUR);
  const boxes: SinceRecord["boxes"] = { "a11y-worker-2": { unreachableSince: T0.toISOString(), ...never } };
  const result = boxStatusOf(reading(recordOf(boxes, now), { "a11y-worker-2  192.168.1.50": "unreachable" }, { now }), now);
  const answer = JSON.parse(result.stdout);
  assert.equal(result.code, 0);
  assert.deepEqual([answer.readAt, answer.sweptAt], [now.toISOString(), now.toISOString()]);
  assert.deepEqual(answer.boxAlerts.map((a: { box: string }) => a.box), ["a11y-worker-2"], "the live row's `name  address` shape is keyed on the name alone");
  assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(result.stdout), result.stdout);
});

const REFUSALS: [string, Reading, RegExp][] = [
  ["no sweep has run", reading({ missing: true }, {}), /no sweep has run yet/],
  ["the record is unreadable", reading({ unreadable: "the sweep record is not JSON" }, {}), /not JSON/],
  ["the record is older than the sweep's stale limit", reading(recordOf({}, new Date(T0.getTime() - SWEEP_STALE_MS - 1)), {}), /a11y-fleet-sweep\.timer is not running/],
  ["the manifest could not be read", reading(recordOf({}), {}, { unreadable: "deploy-pins.json is missing" }), /deploy-pins\.json is missing/],
];
for (const [name, r, why] of REFUSALS) {
  test(`${name}: exit 1, empty stdout, one line on stderr`, () => {
    const result = boxStatusOf(r, T0);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, why);
    assert.equal(result.stderr.trim().split("\n").length, 1);
  });
}

test("a record exactly at the stale limit is still read", () => {
  assert.equal(boxStatusOf(reading(recordOf({}, new Date(T0.getTime() - SWEEP_STALE_MS)), {}), T0).code, 0);
});

test("a reading that throws is a refusal naming the cause, not an empty list", async () => {
  const result = await remote(async () => { throw new Error("inventory is missing"); }, () => T0);
  assert.deepEqual([result.code, result.stdout], [1, ""]);
  assert.match(result.stderr, /inventory is missing/);
});

test("the live reading takes the record from its file on this host, never over ssh to the control plane", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-box-status-"));
  const saved = { host: process.env.A11Y_CONTROL_HOST, file: process.env.A11Y_CONTROL_HOST_FILE };
  try {
    const sincePath = join(dir, "since.json");
    const now = new Date();
    const swept = new Date(now.getTime() - 3_600_000);
    const since = new Date(now.getTime() - 30 * HOUR).toISOString();
    writeFileSync(sincePath, JSON.stringify({ version: 1, sweptAt: swept.toISOString(), boxes: { "a11y-worker-2": { unreachableSince: since, offBuildSince: null, offBuildFields: [] } } }));
    // With no address for the control plane an ssh read would be `unreadable`; a file read does not need one.
    delete process.env.A11Y_CONTROL_HOST;
    process.env.A11Y_CONTROL_HOST_FILE = join(dir, "absent");
    const result = await remote(() => readLive({ sincePath, workers: () => [{ name: "a11y-worker-2", url: "http://192.0.2.2:8765" }],
      probe: async ({ name, url }) => ({ name, url, reachable: false, error: "down" }) }));
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).boxAlerts, [{ box: "a11y-worker-2", condition: "unreachable", since, check: "sweep", reason: UNREACHABLE_ACTION }]);
  } finally {
    for (const [key, value] of [["A11Y_CONTROL_HOST", saved.host], ["A11Y_CONTROL_HOST_FILE", saved.file]] as const) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A11-835: the live reading takes the trials from this host's disk: an owned one raises nothing, a lapsed one is off-build", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-box-trial-"));
  try {
    const box = "a11y-worker-16";
    const now = new Date();
    const hoursAgo = (hours: number) => new Date(now.getTime() - hours * HOUR).toISOString();
    const expected = { Windows: "1", Edge: "2", NVDA: "3", "Worker code": "manifest", Display: "1920x1080" };
    const sincePath = join(dir, "since.json"), trialsPath = join(dir, "trials.json");
    const jobs = new JobStore(join(dir, "jobs"));
    mkdirSync(jobs.dir);
    writeFileSync(sincePath, JSON.stringify({ version: 1, sweptAt: hoursAgo(1), boxes: { [box]: { unreachableSince: null, offBuildSince: hoursAgo(9), offBuildFields: ["NVDA", "Worker code"] } } }));
    const answerWith = async (startedAt: string) => {
      writeFileSync(trialsPath, JSON.stringify([{ box, owner: "A11-813", release: "r@0.26.0", code: "trial", core: "c", startedAt, nvda: "4" }]));
      const result = await remote(() => readLive({ sincePath, trialsPath, jobs, expected: () => expected, workers: () => [{ name: box, url: "http://192.0.2.16:8765" }],
        probe: async (worker) => ({ ...worker, reachable: true, health: { ok: true, ready: true, busy: false, code: "trial",
          environment: { browserVersion: "2", screenReaderVersion: "4", windowsBuild: "1", displayMode: "1920x1080" } } }) }));
      assert.equal(result.code, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const owned = await answerWith(hoursAgo(1));
    assert.deepEqual(owned.boxAlerts, []);
    assert.deepEqual(owned.trials.map((t: { box: string; owner: string; owned: boolean }) => [t.box, t.owner, t.owned]), [[box, "A11-813", true]]);
    assert.equal(owned.trialsUnread, null);
    const lapsed = (await answerWith(hoursAgo(5))).boxAlerts;
    assert.deepEqual(lapsed.map(({ box: name, condition, since }: Record<string, string>) => [name, condition, since]), [[box, "off-build", hoursAgo(9)]], "nobody has run a job for it in 2 h");
    writeFileSync(trialsPath, "{not json");
    const unread = await remote(() => readLive({ sincePath, trialsPath, jobs, workers: () => [], expected: () => expected }));
    assert.match(JSON.parse(unread.stdout).trialsUnread, /not JSON/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const dayAt = (checkedAt: Date): FreezeDay => ({ day: "2026-12-20", startedAt: checkedAt.toISOString(), checkedAt: checkedAt.toISOString(), frozen: [], putBack: {}, putBackTally: { since: "2026-12-20", levers: {} },
  unreachable: [], failed: [], leased: {}, unfinished: {}, parked: [], missed: {} });

test("A11-835: a freeze that has not run for 36 h refuses and names its timer; at 36 h it is still read, and none at all is the time before its first firing", () => {
  const swept = reading(recordOf({}), {});
  const answerAt = (age: number) => boxStatusOf(swept, T0, { freeze: dayAt(new Date(T0.getTime() - age)), drift: null });
  assert.equal(answerAt(FREEZE_DAY_STALE_MS).code, 0);
  const stale = answerAt(FREEZE_DAY_STALE_MS + 1);
  assert.deepEqual([stale.code, stale.stdout], [1, ""]);
  assert.match(stale.stderr, /last ran 36 h ago .*a11y-fleet-freeze-daily\.timer is not running/);
  assert.equal(boxStatusOf(swept, T0, { freeze: null, drift: null }).code, 0);
});

test("A11-835: the two checks' records are read from their files: none is not a failure, and one that is damaged is", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-box-checks-"));
  try {
    const freezePath = join(dir, "day.json"), driftPath = join(dir, "drift.json");
    assert.deepEqual(readChecks({ freezePath, driftPath }), { freeze: null, drift: null });
    writeFileSync(freezePath, JSON.stringify(dayAt(T0)));
    assert.deepEqual(readChecks({ freezePath, driftPath }).freeze, dayAt(T0));
    writeFileSync(freezePath, "{ half");
    const refused = boxStatusOf(reading(recordOf({}), {}), T0, readChecks({ freezePath, driftPath }));
    assert.deepEqual([refused.code, refused.stdout], [1, ""]);
    assert.match(refused.stderr, /the freeze's day could not be read/);
    rmSync(freezePath);
    writeFileSync(driftPath, "{ half");
    const lost = boxStatusOf(reading(recordOf({}), {}), T0, readChecks({ freezePath, driftPath }));
    assert.deepEqual([lost.code, lost.stdout], [1, ""]);
    assert.match(lost.stderr, /the drift check's record could not be read/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
