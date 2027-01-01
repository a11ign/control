/**
 * THE REMOTE HALF OF `fleet status` (A11-784): the boxes the control plane lists as over a threshold, as the board reads them.
 *
 *     cd /root/control && node --import <tsx> src/fleet-box-status/remote.ts
 *
 * `fleet status --json` reaches the control plane over its SSH and runs this from `/root/control`, the tree the sweep (`fleet-sweep.ts`) runs from, so the record
 * and the manifest it is read against agree. It calls `fleetStatus()` in-process, as the sweep does, with the reads it does not need left empty, and maps
 * `since.overdue` to `boxAlerts`. `overdueOf` (`fleet-since.ts`) applies the sweep's thresholds (24 h unreachable, 2 h off the build).
 *
 * Two more checks fail a unit on this host, and each failure is an alert too, because `boxAlerts` is the only list the board reads (A11-835): a box the daily freeze
 * missed (`freeze-day.ts`), and a difference the hourly drift check has seen for 2 h that the live reading still shows. A box is listed once, however many checks it fails.
 *
 * Control's own two checkouts on this host are listed too when one is stale or broken (A11-839, `checkout-follow/alerts.ts`), and `copies` says how each stands. A manifest that
 * cannot be read is `/root/control`'s alert and not a refusal: the board shows an alert at its next read and a refused read only after a day of them. Which boxes are off the
 * build cannot be told then, so the sweep and the drift check list none.
 *
 * A failed unit of this host that is about no box is listed too (A11-1248, `failed-units/`): the gate heartbeat, which can tell nobody else.
 *
 * A box off the build only by a trial somebody owns is in `trials` and not in `boxAlerts` (A11-835). The trial file and its owner's jobs are read from this host's disk.
 *
 * Read-only: it wakes no box and never touches the record, which only the sweep's timer writes.
 *
 * A reading that cannot be trusted is a failure and never a short or empty list: exit 1, nothing on stdout, one line on stderr naming the cause (the record is
 * missing or unreadable, it is older than `SWEEP_STALE_MS`; or the freeze's day or the
 * drift record is unreadable, or the day is older than `FREEZE_DAY_STALE_MS`). A record that is not there is not a failure: that is the time before its first firing. Alerts do not change the exit code.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fleetStatus } from "../fleet-status.ts";
import type { ParkedBox } from "../fleet-parked.ts";
import type { WorkerProbe } from "../fleet-status.ts";
import type { SwitchReport } from "../fleet-switch.ts";
import { FLEET_DRIFT_PATH, differenceWords, driftAged, readPreviousRecord, workersToRead } from "../fleet-drift.ts";
import type { DriftRecord } from "../fleet-drift.ts";
import { FREEZE_DAY_PATH, FREEZE_DAY_STALE_MS, parseFreezeDay } from "../fleet-leases/freeze-day.ts";
import type { FreezeDay } from "../fleet-leases/freeze-day.ts";
import { OFF_BUILD_OVERDUE_MS, SINCE_RECORD_PATH, SWEEP_STALE_MS, nameOf, readSinceFile } from "../fleet-since.ts";
import type { Overdue } from "../fleet-since.ts";
import type { DriftField, ExpectedFleet } from "../fleet-pins.ts";
import { ownerJobsHere, readTrialsHere } from "../fleet-trials-here.ts";
import type { TrialIdleRead, TrialStatus } from "../fleet-trials.ts";
import { idleReadHere } from "../fleet-trial-waits/commands.ts";
import type { JobStore } from "../fleet-jobs/store.ts";
import { alertsIn, judgeControlMachine, readControlMachineCopies } from "../checkout-follow/alerts.ts";
import type { ControlMachineCopies, CopyJudgement, CopyStatus } from "../checkout-follow/alerts.ts";
import { exitWhenFlushed } from "../fleet-jobs/exit.ts";
import type { AsleepBox, AsleepRead } from "../fleet-asleep/asleep.ts";
import { readAsleepHere } from "../fleet-asleep/here.ts";
import { failedUnitAlerts } from "../failed-units/failed-units.ts";
import type { UnitAlert } from "../failed-units/failed-units.ts";

/** The board reads the first three. `check` is what failed and `reason` is its own words, for a person. */
export type BoxAlert = { box: string; condition: "unreachable" | "off-build"; since: string; check: "sweep" | "freeze" | "drift" | "copy" | "unit"; reason: string };
export type BoxStatus = {
  readAt: string; sweptAt: string; boxAlerts: BoxAlert[]; parked: ParkedBox[];
  /** The boxes our own idle power-off switched off (A11-1108), and why that could not be told, or null. */
  asleep?: AsleepBox[]; asleepUnread?: string | null;
  /** Every recorded trial, and why the records could not be read (then none is excused). */
  trials: TrialStatus[]; trialsUnread: string | null;
  /** Why which trial boxes are idle and who waits could not be told (A11-1092), or null. */
  trialIdleUnread?: string | null;
  /** How each of control's own checkouts stands, listed or not. */
  copies: CopyStatus[];
};

/** What this half needs of a `fleetStatus()` reading. */
export type Reading = {
  since: { sweptAt: string | null; unread: string | null; overdue: Overdue[] };
  drift: { unreadable: string | null; differences: { box: string; field: DriftField; trial?: string }[] };
  parked: ParkedBox[];
  asleep?: AsleepBox[];
  asleepUnread?: string | null;
  trials: TrialStatus[];
  trialsUnread: string | null;
  trialIdleUnread?: string | null;
};

export type RemoteResult = { code: number; stdout: string; stderr: string };

const refuse = (why: string): RemoteResult => ({ code: 1, stdout: "", stderr: `${why}\n` });

/** What the two timers of `freeze-schedule.yml` left on this host. Absent: neither has run yet. */
export type Checks = { freeze: FreezeDay | { unreadable: string } | null; drift: DriftRecord | { unreadable: string } | null; units?: UnitAlert[] };

/** The boxes the freeze owes. One that was off reads as unreachable; one with a lever that did not hold, or that was never frozen though it is up, as off the build. */
const freezeAlerts = (day: Checks["freeze"]): BoxAlert[] =>
  Object.entries(day === null || "unreadable" in day ? {} : day.missed).map(([box, { why, reason, since }]) =>
    ({ box, condition: why === "not-reached" ? "unreachable" : "off-build", since, check: "freeze", reason: `not frozen: ${reason}` }));

/** The drift that fails the hourly unit, while the live reading still shows that field differ on that box and no trial excuses it. */
function driftAlerts(record: Checks["drift"], live: Reading["drift"]["differences"]): BoxAlert[] {
  const stillThere = ({ box, field }: { box: string; field: DriftField }) => live.some((now) => nameOf(now.box) === box && now.field === field && now.trial === undefined);
  return (record === null || !("differences" in record) ? [] : driftAged(record, OFF_BUILD_OVERDUE_MS)).filter(stillThere)
    .map((difference) => ({ box: difference.box, condition: "off-build", since: difference.since, check: "drift", reason: differenceWords(difference) }));
}

/** Each box once, by the first check that names it. A parked box is waiting for a person already. */
function oneEach(alerts: BoxAlert[], parked: ParkedBox[]): BoxAlert[] {
  const named = new Set(parked.map(({ box }) => box));
  return alerts.filter(({ box }) => !named.has(box) && named.add(box));
}

const sweepAlerts = (overdue: Overdue[]): BoxAlert[] => overdue.map(({ box, kind, since, action }) => ({ box, condition: kind, since, check: "sweep", reason: action }));

const alertsOf = ({ since, drift, parked }: Reading, { freeze, drift: recorded }: Checks): BoxAlert[] =>
  oneEach([...sweepAlerts(since.overdue), ...freezeAlerts(freeze), ...driftAlerts(recorded, drift.differences)], parked);

/** Why the two checks' records cannot be trusted, or null. */
function checksRefusal({ freeze, drift }: Checks, now: Date): string | null {
  if (drift !== null && !("differences" in drift)) return `the drift check's record could not be read: ${drift.unreadable}`;
  if (freeze === null) return null;
  if ("unreadable" in freeze) return `the freeze's day could not be read: ${freeze.unreadable}`;
  const age = now.getTime() - Date.parse(freeze.checkedAt);
  return age > FREEZE_DAY_STALE_MS ? `the freeze last ran ${Math.floor(age / 3_600_000)} h ago (${freeze.checkedAt}): a11y-fleet-freeze-daily.timer is not running` : null;
}

/** The sweep's unit stops when `/root/control` cannot follow `main`, so a fault of that copy is named and the timer is not blamed. */
const whyNoSweep = ([control]: CopyJudgement[]): string =>
  control?.alert ? `the sweep needs ${control.alert.box}, and ${control.alert.reason}` : "a11y-fleet-sweep.timer is not running";

/** The answer for a reading taken at `now`, or the refusal naming why it cannot be trusted. PURE. */
export function boxStatusOf(reading: Reading, now: Date, checks: Checks, copies: ControlMachineCopies): RemoteResult {
  const { since, drift, parked, asleep = [], asleepUnread = null, trials, trialsUnread, trialIdleUnread = null } = reading;
  if (since.unread !== null || since.sweptAt === null) return refuse(`the box record could not be read: ${since.unread ?? "no sweep record"}`);
  const age = now.getTime() - Date.parse(since.sweptAt);
  const judged = judgeControlMachine(copies, { now, manifestUnread: drift.unreadable });
  if (age > SWEEP_STALE_MS) return refuse(`the box record is ${Math.floor(age / 3_600_000)} h old (swept ${since.sweptAt}): ${whyNoSweep(judged)}`);
  const stale = checksRefusal(checks, now);
  if (stale !== null) return refuse(stale);
  const answer: BoxStatus = { readAt: now.toISOString(), sweptAt: since.sweptAt, boxAlerts: [...alertsOf(reading, checks), ...alertsIn(judged), ...checks.units ?? []], parked, asleep, asleepUnread, trials, trialsUnread, trialIdleUnread,
    copies: judged.map(({ status }) => status) };
  return { code: 0, stdout: `${JSON.stringify(answer)}\n`, stderr: "" };
}

const NO_SWITCH: SwitchReport = { lines: [], states: [], table: null, ifIndexIsPort: null };

/** The live reading: the workers' own answers and the sweep's record, and none of the reads this half does not use (link layer, MACs, switch). */
export type LiveDeps = { sincePath?: string; trialsPath?: string; jobs?: JobStore; expected?: () => ExpectedFleet; workers?: typeof workersToRead; probe?: (worker: { name: string; url: string }) => Promise<WorkerProbe>; trialIdle?: () => TrialIdleRead; asleepRead?: () => AsleepRead };

export function readLive({ sincePath = SINCE_RECORD_PATH, trialsPath, jobs, expected, workers = workersToRead, probe, trialIdle = idleReadHere, asleepRead = () => readAsleepHere(".", sincePath) }: LiveDeps = {}): Promise<Reading> {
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
    trialIdle: () => trialIdle(),
    asleepRead: () => asleepRead(),
  });
}

/** The two records, from the checkout this runs in: the one their units write them to. */
export function readChecks({ freezePath = FREEZE_DAY_PATH, driftPath = FLEET_DRIFT_PATH }: { freezePath?: string; driftPath?: string } = {}): Checks {
  const drift = readPreviousRecord(driftPath);
  return { freeze: existsSync(freezePath) ? parseFreezeDay(readFileSync(freezePath, "utf8")) ?? { unreadable: `${freezePath} is not a freeze day` } : null,
    drift: drift.previousUnreadable ? { unreadable: `${driftPath} is not a drift record` } : drift.previous };
}

export type RemoteDeps = { read?: () => Promise<Reading>; now?: () => Date; checks?: () => Checks; copies?: () => ControlMachineCopies; units?: () => UnitAlert[] };

export async function remote({ read = readLive, now = () => new Date(), checks = readChecks, copies = readControlMachineCopies, units = failedUnitAlerts }: RemoteDeps = {}): Promise<RemoteResult> {
  try {
    return boxStatusOf(await read(), now(), { ...checks(), units: units() }, copies());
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
