/** The remote half of `fleet status` (A11-784): `boxAlerts` from the sweep's record, crossed with a live reading by the same `overdueOf` `fleet:status` uses. */
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { SWEEP_STALE_MS, OFF_BUILD_OVERDUE_MS, UNREACHABLE_OVERDUE_MS, sinceReport } from "../fleet-since.ts";
import type { SinceRead, SinceRecord } from "../fleet-since.ts";
import { boxStatusOf, readLive, remote } from "./remote.ts";
import type { Reading } from "./remote.ts";

const T0 = new Date(Date.UTC(2026, 11, 20, 0, 0, 0));
const after = (ms: number) => new Date(T0.getTime() + ms);
const HOUR = 3_600_000;
const never = { offBuildSince: null, offBuildFields: [] as never[] };

/** A reading as `fleetStatus` builds it: the record's `since` report over the live rows and drift. */
function reading(read: SinceRead, states: Record<string, string>, { differences = [], unreadable = null, now = after(0) }: { differences?: { box: string; field: "Edge" }[]; unreadable?: string | null; now?: Date } = {}): Reading {
  const live = { rows: Object.entries(states).map(([name, state]) => ({ name, state })), drift: { unreadable, differences } };
  return { since: sinceReport(read, live, now, {}), drift: { unreadable } };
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
  assert.deepEqual(alerts, [{ box: "a11y-worker-2", condition: "unreachable", since: T0.toISOString() }]);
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
      probe: async ({ name, url }) => ({ name, url, reachable: false, error: "down" }), knownSilent: {} }));
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).boxAlerts, [{ box: "a11y-worker-2", condition: "unreachable", since }]);
  } finally {
    for (const [key, value] of [["A11Y_CONTROL_HOST", saved.host], ["A11Y_CONTROL_HOST_FILE", saved.file]] as const) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A11-784: on the first day of the record, boxes 2 to 5 are listed unreachable from the time known before it, through the real read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a11-784-known-"));
  try {
    const sincePath = join(dir, "since.json");
    const names = ["a11y-worker-2", "a11y-worker-3", "a11y-worker-4", "a11y-worker-5"];
    const swept = new Date(Date.now() - 3_600_000);
    writeFileSync(sincePath, JSON.stringify({ version: 1, sweptAt: swept.toISOString(), boxes: Object.fromEntries(names.map((n) => [n, { unreachableSince: swept.toISOString(), offBuildSince: null, offBuildFields: [] }])) }));
    const result = await remote(() => readLive({ sincePath, workers: () => names.map((name, i) => ({ name, url: `http://192.0.2.${i + 2}:8765` })),
      probe: async ({ name, url }) => ({ name, url, reachable: false, error: "down" }) }));
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).boxAlerts.map((a: { box: string; condition: string }) => `${a.box} ${a.condition}`), names.map((n) => `${n} unreachable`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
