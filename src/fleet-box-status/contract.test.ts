/**
 * THE BOARD'S READING OF `fleet status --json` (A11-784, HEY-209). `boxRecordOf` and its helpers are COPIED from `agent-org` `src/ticket-mode/fleet-boxes/record.ts` at v0.423.3,
 * with `parsedStatus` from `src/ticket-mode/wait-on/wait-read.ts`, types removed. The client's real output goes through it. A change to the board's reader is a change to this copy.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { statusCommand } from "./command.ts";
import { boxStatusOf } from "./remote.ts";
import type { Reading } from "./remote.ts";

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
const overdue = [
  { box: "a11y-worker-2", kind: "unreachable" as const, since: new Date(T0).toISOString(), hours: 30, action: "x" },
  { box: "a11y-worker-9", kind: "off-build" as const, since: new Date(T0 + 3_600_000).toISOString(), hours: 29, action: "y" },
];
const reading = (list: typeof overdue): Reading => ({ since: { sweptAt: NOW.toISOString(), unread: null, overdue: list }, drift: { unreadable: null }, parked: [], trials: [], trialsUnread: null });

/** What `fleet status --json` prints: the remote half's answer through the client. */
function printed(list: typeof overdue): string {
  const remote = boxStatusOf(reading(list), NOW);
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
  const remote = boxStatusOf({ ...reading([]), parked }, NOW);
  assert.deepEqual(boxRecordOf(remote.stdout), { alerts: [], skipped: [] });
  let out = "";
  statusCommand([], { call: () => ({ reached: true, code: 0, stdout: remote.stdout, stderr: "" }), out: (t) => { out += t; }, err: () => {} });
  assert.match(out, /^a11y-worker-2 {2}parked since 2026-12-22: no answer to Wake on LAN$/m);
});

test("A11-835: the board ignores the trials, and the client prints one TRIAL line per box, or why they could not be read", () => {
  const since = new Date(T0).toISOString();
  const trial = { box: "a11y-worker-16", owner: "A11-813", release: "r@0.26.0", startedAt: since, owned: true, unownedSince: null, lastSeen: since, orphaned: false };
  const table = (answer: Partial<Reading>) => {
    const remote = boxStatusOf({ ...reading([]), ...answer }, NOW);
    assert.deepEqual(boxRecordOf(remote.stdout), { alerts: [], skipped: [] });
    let out = "";
    statusCommand([], { call: () => ({ reached: true, code: 0, stdout: remote.stdout, stderr: "" }), out: (t) => { out += t; }, err: () => {} });
    return out;
  };
  assert.match(table({ trials: [trial] }), /^TRIAL a11y-worker-16: r@0\.26\.0 for A11-813 since /m);
  assert.match(table({ trialsUnread: "not JSON" }), /^TRIAL records unread: not JSON$/m);
});
