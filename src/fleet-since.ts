/**
 * HOW LONG EACH BOX HAS BEEN UNREACHABLE, OR READY BUT OFF THE FLEET'S BUILD (A11-735).
 *
 * `fleet:status` reads the fleet now and keeps no memory, so it cannot say "for how long". `a11y-fleet-sweep.timer` runs `fleet-sweep.ts` on the control
 * plane: it wakes the boxes that do not answer, reads the fleet again, and writes this record. `fleet:status` reads the record and crosses it with its own
 * live reading before it prints a line, so a box that recovered between sweeps is never reported.
 *
 * - `unreachableSince`: the box did not answer, even after the sweep's wake. Auto-off makes "off" normal, so only a box that does not rise when woken is a
 *   box that needs a person at the power or the cable.
 * - `wakeFailedAt`: when the sweep's own wake of that unreachable box failed (A11-1218). The asleep rule reads it (`fleet-asleep/asleep.ts`), so a box
 *   whose wake proof could not be dropped is still not called asleep.
 * - `offBuildSince`: the box is ready and differs from `deploy-pins.json` (Windows, Edge, NVDA or worker code). "The fleet's build" is the manifest, not the
 *   boxes' modal value (CLAUDE.md, docs/adr/0001).
 *
 * A box that does not answer, or is busy or warming, has not been shown back on the build, so its off-build time is CARRIED (`fleet-drift.ts`'s rule: a
 * difference that goes to sleep is still a difference). The record holds box names, times and field names, never an address.
 *
 * Only the sweep writes the record; everything else reads it. Nothing here starts a process except `readSinceLive`'s one `cat` over the control-plane transport.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sshToControlPlane } from "./control-plane-fleet.ts";
import { DRIFT_FIELDS } from "./fleet-pins.ts";
import type { DriftField } from "./fleet-pins.ts";

/** A literal: `fleet:status` on the agents host reads it over ssh, where `$STATE_DIRECTORY` does not exist. The unit's `StateDirectory=a11y-fleet-sweep` creates the directory outside every checkout. */
export const SINCE_RECORD_PATH = "/var/lib/a11y-fleet-sweep/since.json";

/** Printed by the remote read when the record file does not exist. */
export const SINCE_ABSENT = "__A11_SINCE_ABSENT__";

const HOUR_MS = 3_600_000;
export const UNREACHABLE_OVERDUE_MS = 24 * HOUR_MS;
export const OFF_BUILD_OVERDUE_MS = 2 * HOUR_MS;
/** A day plus slack: a record older than this means the timer is not running. */
export const SWEEP_STALE_MS = 26 * HOUR_MS;

export type BoxSince = { unreachableSince: string | null; offBuildSince: string | null; offBuildFields: DriftField[]; wakeFailedAt?: string; };
export type SinceRecord = { version: 1; sweptAt: string; boxes: Record<string, BoxSince>; };
export type SinceRead = { record: SinceRecord; } | { missing: true; } | { unreadable: string; };

/** What the record needs of a `fleetStatus()` reading: each box's state, and the differences from the manifest. */
export type SinceReading = {
  rows: { name: string; state: string; }[];
  drift: { unreadable: string | null; differences: { box: string; field: DriftField; trial?: string; }[]; };
};

export type Overdue = { box: string; kind: "unreachable" | "off-build"; since: string; hours: number; action: string; };

/** A row name is `<inventory name>  <address>` when the inventory supplied the address: the record keys on the inventory name alone. */
export const nameOf = (name: string): string => String(name).split(/\s+/)[0] ?? "";
const byBox = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isTime = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));

const fieldsOf = (differences: SinceReading["drift"]["differences"], box: string): DriftField[] =>
  DRIFT_FIELDS.filter((field) => differences.some((difference) => nameOf(difference.box) === box && difference.field === field));

/** The sweep's own wake: the boxes it woke, whether each failed, and when it ended. */
export type SweepWake = { at: Date; results: { name: string; failed: boolean; }[]; };

/** A box this sweep woke takes the wake's outcome; one it did not wake keeps what it had. No failure is no field. */
function wakeFailureOf(box: string, before: BoxSince | undefined, wake: SweepWake | undefined): { wakeFailedAt?: string; } {
  const woken = wake?.results.find((result) => result.name === box);
  if (woken !== undefined) return woken.failed ? { wakeFailedAt: wake!.at.toISOString() } : {};
  return before?.wakeFailedAt === undefined ? {} : { wakeFailedAt: before.wakeFailedAt };
}

/** The next record. Pure: `reading` is the sweep's second reading, after the wake. A box that left the inventory drops out. */
export function advanceSince(previous: SinceRecord | null, reading: SinceReading, now: Date, wake?: SweepWake): SinceRecord {
  const at = now.toISOString();
  const boxes: Record<string, BoxSince> = {};
  for (const row of reading.rows) {
    const box = nameOf(row.name);
    const before = previous?.boxes[box];
    const carried = { offBuildSince: before?.offBuildSince ?? null, offBuildFields: before?.offBuildFields ?? [] };
    if (row.state === "unreachable") {
      boxes[box] = { unreachableSince: before?.unreachableSince ?? at, ...carried, ...wakeFailureOf(box, before, wake) };
    } else if (row.state !== "ready") {
      boxes[box] = { unreachableSince: null, ...carried };
    } else {
      const fields = reading.drift.unreadable === null ? fieldsOf(reading.drift.differences, box) : [];
      boxes[box] = { unreachableSince: null, offBuildSince: fields.length > 0 ? before?.offBuildSince ?? at : null, offBuildFields: fields };
    }
  }
  return { version: 1, sweptAt: at, boxes };
}

/** The fields whose remedy is the whole fleet's run. A box's display is put back by provisioning that box alone (`--limit=<box>`), so it is not one of them. */
type FleetWideField = Exclude<DriftField, "Display">;
const ACTION_FOR_FIELD: Record<FleetWideField, string> = {
  "Worker code": "pnpm run fleet:deploy",
  Edge: "pnpm run fleet:provision",
  NVDA: "pnpm run fleet:provision",
  Windows: "pnpm run fleet:patch",
};
const DISPLAY_ACTION = (box: string): string => `pnpm run fleet:provision -- --limit=${box}`;
export const UNREACHABLE_ACTION = "power/network: check the box is on and cabled; fleet:wake did not raise it";

/**
 * The fleet-wide commands for the fields that need one, then the one box's own provision for a display that is wrong. A fleet-wide provision already
 * lays the display on every box, so it takes the per-box command's place.
 */
function convergeAction(fields: DriftField[], box: string): string {
  const fleetWide = [...new Set(fields.filter((field): field is FleetWideField => field !== "Display").map((field) => ACTION_FOR_FIELD[field]))];
  const display = fields.includes("Display") && !fleetWide.includes(ACTION_FOR_FIELD.Edge) ? [DISPLAY_ACTION(box)] : [];
  const wide = fleetWide.length > 0 ? [`${fleetWide.join("; ")} (across the whole fleet)`] : [];
  return `converge: ${[...wide, ...display].join("; ")}`;
}

/** The boxes over a threshold, by the record's times but only while the LIVE reading still shows the condition. An unreachable box gets only the unreachable line. */
export function overdueOf(record: SinceRecord, live: SinceReading, now: Date): Overdue[] {
  const overdue: Overdue[] = [];
  for (const row of live.rows) {
    const box = nameOf(row.name);
    const entry = record.boxes[box];
    if (entry === undefined) continue;
    if (row.state === "unreachable") {
      const age = entry.unreachableSince === null ? null : now.getTime() - Date.parse(entry.unreachableSince);
      if (entry.unreachableSince !== null && age !== null && age > UNREACHABLE_OVERDUE_MS) {
        overdue.push({ box, kind: "unreachable", since: entry.unreachableSince, hours: Math.floor(age / HOUR_MS), action: UNREACHABLE_ACTION });
      }
      continue;
    }
    const fields = row.state === "ready" && live.drift.unreadable === null ? fieldsOf(live.drift.differences, box) : [];
    if (fields.length === 0 || entry.offBuildSince === null) continue;
    const age = now.getTime() - Date.parse(entry.offBuildSince);
    if (age > OFF_BUILD_OVERDUE_MS) {
      overdue.push({ box, kind: "off-build", since: entry.offBuildSince, hours: Math.floor(age / HOUR_MS), action: convergeAction(fields, box) });
    }
  }
  return overdue.sort((a, b) => byBox(a.box, b.box));
}

const minuteOf = (iso: string): string => `${iso.slice(0, 16)}Z`;

/** One line per overdue box, and one when the record is too old to trust (the timer is not running). */
export function sinceLines(overdue: Overdue[], record: { sweptAt: string; }, now: Date): string[] {
  const lines = overdue.map(({ box, kind, since, hours, action }) =>
    `${box}  ${kind === "unreachable" ? "unreachable" : "off the fleet's build"} ${hours} h (since ${minuteOf(since)}) -- ${action}`);
  const age = now.getTime() - Date.parse(record.sweptAt);
  if (age > SWEEP_STALE_MS) {
    lines.push(`sweep record is ${Math.floor(age / HOUR_MS)} h old: a11y-fleet-sweep.timer is not running (systemctl list-timers a11y-fleet-sweep.timer on the control plane)`);
  }
  return lines;
}

/** A list of drift fields and nothing else: an unknown name is a corrupt record, not a field to drop. */
const isFieldList = (value: unknown): value is DriftField[] =>
  Array.isArray(value) && value.every((field) => DRIFT_FIELDS.some((known) => known === field));

/** One box's entry, or `null` when it is not times and a list of known fields. A record without `wakeFailedAt` is one. */
function boxSinceOf(entry: unknown): BoxSince | null {
  if (!isObject(entry)) return null;
  const { unreachableSince, offBuildSince, offBuildFields, wakeFailedAt } = entry;
  if (!(wakeFailedAt === undefined || isTime(wakeFailedAt))) return null;
  if (!(unreachableSince === null || isTime(unreachableSince)) || !(offBuildSince === null || isTime(offBuildSince)) || !isFieldList(offBuildFields)) return null;
  return { unreachableSince, offBuildSince, offBuildFields: DRIFT_FIELDS.filter((field) => offBuildFields.includes(field)),
    ...(wakeFailedAt === undefined ? {} : { wakeFailedAt }) };
}

/** The record out of its file's text, or why it is not one. Text that is not a version-1 record is never an empty record. */
export function parseSinceRecord(text: string): SinceRead {
  if (text.trim() === "") return { unreadable: "the sweep record is empty" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { unreadable: `the sweep record is not JSON: ${(cause as Error).message}` };
  }
  if (!isObject(parsed) || parsed.version !== 1) return { unreadable: `the sweep record is not version 1 (${JSON.stringify(isObject(parsed) ? parsed.version : parsed)})` };
  if (!isTime(parsed.sweptAt) || !isObject(parsed.boxes)) return { unreadable: "the sweep record has no sweptAt time or no boxes" };
  const boxes: Record<string, BoxSince> = {};
  for (const [box, entry] of Object.entries(parsed.boxes)) {
    const since = boxSinceOf(entry);
    if (since === null) return { unreadable: `the sweep record's entry for ${box} is not a record of times` };
    boxes[box] = since;
  }
  return { record: { version: 1, sweptAt: parsed.sweptAt, boxes } };
}

// The path goes into a remote shell, so it is refused unless it is a plain path (as `fleet-wake.ts` does for its proof ledger).
const PLAIN_PATH = /^\/[\w./-]+$/;

/** The record on the control plane, over the same transport as the wake proof. Never throws: a failed read is `unreadable`, an empty answer is `missing`. */
export function readSinceLive(transport: (command: string, options?: { capture?: boolean; }) => string = sshToControlPlane, path: string = SINCE_RECORD_PATH): SinceRead {
  try {
    if (!PLAIN_PATH.test(path)) throw new Error(`the sweep record path is not a plain absolute path: ${path}`);
    // The command prints a sentinel when there is no file, so an existing empty file (corruption) is told apart from a first run.
    const text = transport(`if [ -f ${path} ]; then cat ${path}; else echo ${SINCE_ABSENT}; fi`, { capture: true });
    return text.trim() === SINCE_ABSENT ? { missing: true } : parseSinceRecord(text);
  } catch (cause) {
    return { unreadable: `the sweep record could not be read: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
}

/** The record from this host's disk, for the sweep on the control plane: no file is `missing`, any other failure is `unreadable`. */
export function readSinceFile(path: string, read: (path: string) => string = (file) => readFileSync(file, "utf8")): SinceRead {
  if (!existsSync(path)) return { missing: true };
  try {
    return parseSinceRecord(read(path));
  } catch (cause) {
    return { unreadable: `the sweep record could not be read: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
}

/** Written whole and renamed into place, so a reader's `cat` never sees half a record. */
export function writeSinceRecord(path: string, record: SinceRecord): void {
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(partial, path);
}

/** What `fleet:status --json` carries (`since`) for the board's reader. A failed read is named, never an empty record that looks healthy. */
export function sinceReport(read: SinceRead, live: SinceReading, now: Date) {
  if ("record" in read) {
    const { record } = read;
    return { sweptAt: record.sweptAt as string | null, boxes: record.boxes, overdue: overdueOf(record, live, now), unread: null as string | null };
  }
  const unread = "missing" in read ? "no sweep has run yet (a11y-fleet-sweep.timer)" : read.unreadable;
  return { sweptAt: null as string | null, boxes: {} as Record<string, BoxSince>, overdue: [] as Overdue[], unread };
}

/** The lines `fleet:status` prints for a report: `since: <why>` when the record was not read, else one per overdue box and the stale-record line. */
export function sinceReportLines(report: ReturnType<typeof sinceReport>, now: Date): string[] {
  if (report.unread !== null || report.sweptAt === null) return [`since: ${report.unread ?? "no sweep record"}`];
  return sinceLines(report.overdue, { sweptAt: report.sweptAt }, now);
}
