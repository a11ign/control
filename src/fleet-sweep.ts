/**
 * THE DAILY SWEEP (A11-735): wake the boxes that do not answer, read the fleet, and keep how long each has been unreachable or off the build.
 *
 * `a11y-fleet-sweep.timer` fires every 15 minutes and this asks whether a sweep is due: none has run, the last was a day ago, or a fleet job ended since it
 * ("after every fleet job" without a hook in the job service). Nearly every firing says `not due` and exits within a second.
 *
 * The wake exists to prove a box CAN rise, not to keep it up: the sweep takes no fleet lock (`keepWokenBoxes` belongs to the command line), so auto-off may
 * power an idle box off again. A box that does not answer after the wake needs a person at the power or the cable; `fleet:status` says so.
 *
 * Exit 0: it ran, or it was not due (an overdue box is a finding `fleet:status` reports, not a failed unit). Exit 2: the inventory or the previous record
 * could not be read; nothing is written and the previous record stays as it was.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { refuseUnknownFlags } from "./worker-fleet-carried.ts";
import { inventoryHosts } from "./fleet-discover.ts";
import { leaveOutParked } from "./fleet-parked.ts";
import type { Parked } from "./fleet-parked.ts";
import { inventoryPathFor } from "./control-plane-fleet.ts";
import { fleetStatus } from "./fleet-status.ts";
import { workersToRead } from "./fleet-drift.ts";
import { withoutTrialDifferences } from "./fleet-trials.ts";
import { ownerJobsHere, readTrialsHere } from "./fleet-trials-here.ts";
import { wakeFailed, wakeFleet, wakeReportLine } from "./fleet-wake.ts";
import type { WakeResult, WakeTarget } from "./fleet-wake.ts";
import { JobStore } from "./fleet-jobs/store.ts";
import { storeDirFromEnv } from "./fleet-jobs/paths.ts";
import { SINCE_RECORD_PATH, advanceSince, nameOf, overdueOf, readSinceFile, sinceLines, writeSinceRecord } from "./fleet-since.ts";
import type { SinceRead, SinceReading, SinceRecord } from "./fleet-since.ts";

refuseUnknownFlags(["--now", "--dry-run", "--play-guard"], { entry: import.meta.url, command: "node src/fleet-sweep.ts" });

const DAY_MS = 24 * 3_600_000;
const ENDED_STATES = ["done", "failed", "cancelled"];

/** When each ended fleet job finished, or why the job store could not be read. One job whose state cannot be read is named, never read as "no job ended". */
export type JobEnds = { endedAt: string[]; } | { unreadable: string; };

export function readJobEnds(store: JobStore = new JobStore(storeDirFromEnv())): JobEnds {
  try {
    const endedAt: string[] = [];
    for (const id of store.list()) {
      const read = store.readState(id);
      if (read !== null && !read.ok) return { unreadable: `${id}: ${read.reason}` };
      const state = read === null ? null : read.value;
      if (state !== null && ENDED_STATES.includes(state.state) && typeof state.finishedAt === "string") endedAt.push(state.finishedAt);
    }
    return { endedAt };
  } catch (cause) {
    return { unreadable: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** Due when there is no record, the record is a day old, or a job ended after it. A store that cannot be read leaves the daily rule alone to decide. */
export function sweepDue({ record, jobs, now }: { record: SinceRecord | null; jobs: JobEnds; now: Date; }): boolean {
  if (record === null) return true;
  const sweptAt = Date.parse(record.sweptAt);
  if (now.getTime() - sweptAt >= DAY_MS) return true;
  return "endedAt" in jobs && jobs.endedAt.some((at) => Date.parse(at) > sweptAt);
}

export type SweepDeps = {
  /** The fleet now. A difference that a trial made carries `trial`: the record keeps its time, and no line is said about it (A11-835). */
  status: () => Promise<SinceReading>;
  /** The inventory's boxes with their addresses and MACs, for the wake. */
  targets: () => (WakeTarget & { parked?: Parked })[];
  wake: (targets: WakeTarget[], options: { log: (line: string) => void; }) => Promise<WakeResult[]>;
  readPrevious: () => SinceRead;
  jobs: () => JobEnds;
  write: (record: SinceRecord) => void;
  now: () => Date;
  log: (line: string) => void;
};

/** The boxes that did not answer and are to be woken. A parked one is named and left as it is: it waits for a person (A11-825). */
function silentToWake(deps: SweepDeps, reading: SinceReading): WakeTarget[] {
  const silent = new Set(reading.rows.filter((row) => row.state === "unreachable").map((row) => nameOf(row.name)));
  const { usable, skipped } = leaveOutParked(deps.targets().filter((target) => silent.has(target.name)));
  for (const line of skipped) deps.log(`not woken: ${line}`);
  return usable;
}

/** The overdue boxes that still need saying: a parked one has been said. */
function unparked<T extends { box: string }>(deps: SweepDeps, overdue: T[]): T[] {
  const parked = new Set(deps.targets().filter((target) => target.parked).map((target) => target.name));
  return overdue.filter(({ box }) => !parked.has(box));
}

/** The sweep as a function of its dependencies. Returns the exit code. */
export async function sweep(deps: SweepDeps, flags: { now?: boolean; dryRun?: boolean; } = {}): Promise<number> {
  const previous = deps.readPrevious();
  if ("unreadable" in previous) {
    deps.log(`fleet-sweep: ${previous.unreadable}; nothing was written, the previous record is left as it was`);
    return 2;
  }
  const before = "record" in previous ? previous.record : null;
  const jobs = deps.jobs();
  if ("unreadable" in jobs) deps.log(`fleet-sweep: the job store could not be read (${jobs.unreadable}); only the daily rule decides`);
  if (!flags.now && !flags.dryRun && !sweepDue({ record: before, jobs, now: deps.now() })) {
    deps.log(`not due: last sweep ${before?.sweptAt ?? "never"}, no fleet job ended since`);
    return 0;
  }
  const first = await deps.status();
  if (flags.dryRun) {
    const record = advanceSince(before, first, deps.now());
    deps.log("fleet-sweep: dry run, nobody woken and nothing written. The record that would be written:");
    deps.log(JSON.stringify(record, null, 2));
    return 0;
  }
  const targets = silentToWake(deps, first);
  const woken = targets.length > 0 ? await deps.wake(targets, { log: deps.log }) : [];
  const wake = { at: deps.now(), results: woken.map((result) => ({ name: result.name, failed: wakeFailed(result) })) };
  for (const result of woken) deps.log(wakeReportLine(result));
  const second = targets.length > 0 ? await deps.status() : first;
  const now = deps.now();
  const record = advanceSince(before, second, now, wake);
  deps.write(record);
  for (const line of sinceLines(unparked(deps, overdueOf(record, withoutTrialDifferences(second), now)), record, now)) deps.log(line);
  return 0;
}

function liveDeps(): SweepDeps {
  const inventory = inventoryPathFor();
  return {
    status: async () => {
      const { rows, drift } = await fleetStatus({ workers: workersToRead, sinceRead: () => ({ missing: true }), trialsRead: () => readTrialsHere(), ownerJobs: (owner) => ownerJobsHere(owner) });
      return { rows, drift };
    },
    targets: () => inventoryHosts(readFileSync(inventory, "utf8")).map(({ name, host, mac, parked }) => ({ name, host, mac, parked })),
    wake: (targets, options) => wakeFleet(targets, options),
    readPrevious: () => readSinceFile(SINCE_RECORD_PATH),
    jobs: () => readJobEnds(),
    write: (record) => writeSinceRecord(SINCE_RECORD_PATH, record),
    now: () => new Date(),
    log: (line) => process.stdout.write(`${line}\n`),
  };
}

/** The status line the unit's shell appends after the service manager's list of running plays: the guard reads the list's own exit status from it. */
export const GUARD_STATUS_PREFIX = "list-units-exit:";

/**
 * The running-play guard behind the unit's `ExecCondition=` (a false condition, exit 1, skips the run; exit 0 lets it go on). Input is the list of running play
 * units followed by a `list-units-exit:<n>` line. Exit 0 only when the list was read (status 0) and names no unit; a play listed, a non-zero status, or a
 * missing or malformed status line (an unreadable answer) is exit 1, because the play is then assumed to be running.
 */
export function playGuard(input: string): { code: 0 | 1; line: string; } {
  const lines = input.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const status = lines.pop();
  if (status !== `${GUARD_STATUS_PREFIX}0`) return { code: 1, line: `sweep: the running plays could not be read (${status ?? "no answer"}), not now` };
  if (lines.length > 0) return { code: 1, line: `sweep: a play is running (${lines.join("; ")}), not now` };
  return { code: 0, line: "sweep: no play is running" };
}

async function main() {
  if (process.argv.includes("--play-guard")) {
    const { code, line } = playGuard(readFileSync(0, "utf8"));
    process.stdout.write(`${line}\n`);
    process.exitCode = code;
    return;
  }
  try {
    process.exitCode = await sweep(liveDeps(), { now: process.argv.includes("--now"), dryRun: process.argv.includes("--dry-run") });
  } catch (cause) {
    process.stderr.write(`fleet-sweep: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
