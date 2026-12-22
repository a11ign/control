/**
 * THE REMOTE HALF OF `fleet status` (A11-784): the boxes the control plane lists as over a threshold, as the board reads them.
 *
 *     cd /root/control && node --import <tsx> src/fleet-box-status/remote.ts
 *
 * `fleet status --json` reaches the control plane over its SSH and runs this from `/root/control`, the tree the sweep (`fleet-sweep.ts`) runs from, so the record
 * and the manifest it is read against agree. It calls `fleetStatus()` in-process, as the sweep does, with the reads it does not need left empty, and maps
 * `since.overdue` to `boxAlerts`. `overdueOf` (`fleet-since.ts`) stays the only place the thresholds (24 h unreachable, 2 h off the build) are applied.
 *
 * A box off the build only by a trial somebody owns is in `trials` and not in `boxAlerts` (A11-835). The trial file and its owner's jobs are read from this host's disk.
 *
 * Read-only: it wakes no box and never touches the record, which only the sweep's timer writes.
 *
 * A reading that cannot be trusted is a failure and never a short or empty list: exit 1, nothing on stdout, one line on stderr naming the cause (the record is
 * missing or unreadable, it is older than `SWEEP_STALE_MS`, or the manifest could not be read). Alerts do not change the exit code.
 */
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fleetStatus } from "../fleet-status.ts";
import type { ParkedBox } from "../fleet-parked.ts";
import type { WorkerProbe } from "../fleet-status.ts";
import type { SwitchReport } from "../fleet-switch.ts";
import { workersToRead } from "../fleet-drift.ts";
import { SINCE_RECORD_PATH, SWEEP_STALE_MS, readSinceFile } from "../fleet-since.ts";
import type { Overdue } from "../fleet-since.ts";
import type { ExpectedFleet } from "../fleet-pins.ts";
import { ownerJobsHere, readTrialsHere } from "../fleet-trials-here.ts";
import type { TrialStatus } from "../fleet-trials.ts";
import type { JobStore } from "../fleet-jobs/store.ts";
import { exitWhenFlushed } from "../fleet-jobs/exit.ts";

export type BoxAlert = { box: string; condition: "unreachable" | "off-build"; since: string };
export type BoxStatus = {
  readAt: string; sweptAt: string; boxAlerts: BoxAlert[]; parked: ParkedBox[];
  /** Every recorded trial, and why the records could not be read (then none is excused). */
  trials: TrialStatus[]; trialsUnread: string | null;
};

/** What this half needs of a `fleetStatus()` reading. */
export type Reading = {
  since: { sweptAt: string | null; unread: string | null; overdue: Overdue[] };
  drift: { unreadable: string | null };
  parked: ParkedBox[];
  trials: TrialStatus[];
  trialsUnread: string | null;
};

export type RemoteResult = { code: number; stdout: string; stderr: string };

const refuse = (why: string): RemoteResult => ({ code: 1, stdout: "", stderr: `${why}\n` });

/** The answer for a reading taken at `now`, or the refusal naming why it cannot be trusted. PURE. */
export function boxStatusOf(reading: Reading, now: Date): RemoteResult {
  const { since, drift, parked, trials, trialsUnread } = reading;
  if (since.unread !== null || since.sweptAt === null) return refuse(`the box record could not be read: ${since.unread ?? "no sweep record"}`);
  const age = now.getTime() - Date.parse(since.sweptAt);
  if (age > SWEEP_STALE_MS) return refuse(`the box record is ${Math.floor(age / 3_600_000)} h old (swept ${since.sweptAt}): a11y-fleet-sweep.timer is not running`);
  if (drift.unreadable !== null) return refuse(`the manifest could not be read, so off-build boxes cannot be told: ${drift.unreadable}`);
  const boxAlerts = since.overdue.map(({ box, kind, since: from }): BoxAlert => ({ box, condition: kind, since: from }));
  const answer: BoxStatus = { readAt: now.toISOString(), sweptAt: since.sweptAt, boxAlerts, parked, trials, trialsUnread };
  return { code: 0, stdout: `${JSON.stringify(answer)}\n`, stderr: "" };
}

const NO_SWITCH: SwitchReport = { lines: [], states: [], table: null, ifIndexIsPort: null };

/** The live reading: the workers' own answers and the sweep's record, and none of the reads this half does not use (link layer, MACs, switch). */
export type LiveDeps = { sincePath?: string; trialsPath?: string; jobs?: JobStore; expected?: () => ExpectedFleet; workers?: typeof workersToRead; probe?: (worker: { name: string; url: string }) => Promise<WorkerProbe> };

export function readLive({ sincePath = SINCE_RECORD_PATH, trialsPath, jobs, expected, workers = workersToRead, probe }: LiveDeps = {}): Promise<Reading> {
  // This half runs ON the control plane, so the record is read from its file as the sweep reads it, not over ssh back to this host.
  return fleetStatus({
    workers,
    ...(probe ? { probe } : {}),
    ...(expected ? { expected } : {}),
    sinceRead: () => readSinceFile(sincePath),
    linkRead: () => new Map(),
    macRead: () => new Map(),
    switchRead: () => NO_SWITCH,
    trialsRead: () => readTrialsHere(trialsPath),
    ownerJobs: (owner) => ownerJobsHere(owner, jobs),
  });
}

export async function remote(read: () => Promise<Reading> = () => readLive(), now: () => Date = () => new Date()): Promise<RemoteResult> {
  try {
    return boxStatusOf(await read(), now());
  } catch (cause) {
    return refuse(`the fleet could not be read: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  const result = await remote();
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  await exitWhenFlushed(result.code);
}
