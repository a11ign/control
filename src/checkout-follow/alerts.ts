/**
 * WHICH OF CONTROL'S CHECKOUTS IS STALE OR BROKEN, AS `fleet status` LISTS IT (A11-839).
 *
 * The board reads one list, `boxAlerts`, and knows two conditions in it, so a copy is listed there as `off-build`, under a name that never changes: it stays one item for
 * as long as it lasts. The two copies on the control machine are judged there (`remote.ts`), and the agents host's `fleet` command by itself (`command.ts`).
 */
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { SERVICE_CHECKOUT } from "../fleet-jobs/paths.ts";
import { withoutAddresses } from "../fleet-jobs/without-addresses.ts";
import { oneLine } from "./failure.ts";
import { controlStatePath, readState, userStatePath } from "./state.ts";
import type { Failure, FollowState } from "./state.ts";

/** How far behind `main`, how long failing, and how long unwritten a copy may be before it is listed. */
export const COPY_OVERDUE_MS = 24 * 3_600_000;

/** What is on disk about one copy. */
export type CopyReading = {
  name: string;
  /** Null when its updater left no state file that can be read. */
  state: FollowState | null;
  /** When the checkout's `deploy-pins.json` last changed: the best time there is for a fault that no state file dates. Null when there is no such file. */
  pinsChangedAt: string | null;
};
export type ControlMachineCopies = { control: CopyReading; jobs: CopyReading };

/** One copy, for a person: `failure` is everything wrong with it but being behind, in one line, or null. */
export type CopyStatus = { copy: string; commit: string | null; behindSince: string | null; failure: string | null };
export type CopyAlert = { box: string; condition: "off-build"; since: string; check: "copy"; reason: string };
export type CopyJudgement = { status: CopyStatus; alert: CopyAlert | null };

/** One thing wrong with a copy. Only a `listed` one reaches the board; the rest are for a person who looks. */
type Fault = { since: string; reason: string; listed: boolean };
type JudgeOptions = {
  now: Date;
  /** Every fleet check reads this copy, so its failed follow is listed at once. */
  failureIsUrgent?: boolean;
  /** Why the manifest could not be read from this copy, or null. */
  manifestUnread?: string | null;
};

/** What is wrong with a copy, and whether the board is told. PURE. */
export function judgeCopy(found: CopyReading, { now, failureIsUrgent = false, manifestUnread = null }: JudgeOptions): CopyJudgement {
  const reading = { ...found, state: isFollowState(found.state) ? found.state : null };
  const { name, state } = reading;
  const faults = [...manifestFaults(reading, manifestUnread, now), ...updaterFaults(reading, now), ...(state ? followFaults(state, { now, failureIsUrgent }) : [])];
  const behindSince = state?.behindSince ?? null;
  const behind = behindSince === null ? [] : [{ since: behindSince, reason: `behind main since ${behindSince}`, listed: isOverdue(behindSince, now) }];
  return {
    status: { copy: name, commit: state?.head ?? null, behindSince, failure: faults.length ? wordsOf(faults) : null },
    alert: alertOf(name, [...faults, ...behind].filter(({ listed }) => listed)),
  };
}

const isOverdue = (since: string, now: Date): boolean => now.getTime() - Date.parse(since) > COPY_OVERDUE_MS;
const undatedSince = ({ pinsChangedAt }: CopyReading, now: Date): string => pinsChangedAt ?? now.toISOString();

const manifestFaults = (reading: CopyReading, unread: string | null, now: Date): Fault[] => unread === null ? [] :
  [{ since: reading.state?.failure?.since ?? undatedSince(reading, now), reason: `the manifest could not be read: ${oneLine(unread)}`, listed: true }];

/** An updater that stopped would otherwise leave a copy that reads as healthy for good. */
function updaterFaults(reading: CopyReading, now: Date): Fault[] {
  if (reading.state === null) return [{ since: undatedSince(reading, now), reason: "its updater has left no record that can be read", listed: true }];
  const { checkedAt } = reading.state;
  return isOverdue(checkedAt, now) ? [{ since: checkedAt, reason: `its updater last ran at ${checkedAt}`, listed: true }] : [];
}

/** What the updater itself wrote down. The last two carry no time of their own, and a play that is running looks like one that was cut short, so neither is listed. */
function followFaults({ failure, head, unfinishedPlayFrom, checkedAt }: FollowState, { now, failureIsUrgent }: { now: Date; failureIsUrgent: boolean }): Fault[] {
  const faults: Fault[] = [];
  if (failure) faults.push({ since: failure.since, reason: `${failure.step} failed: ${withoutAddresses(failure.reason, [])}`, listed: failureIsUrgent || isOverdue(failure.since, now) });
  if (head === null) faults.push({ since: checkedAt, reason: "git could not say where it is", listed: false });
  if (unfinishedPlayFrom) faults.push({ since: checkedAt, reason: `the play that moves it from ${unfinishedPlayFrom} has not finished`, listed: false });
  return faults;
}

/** A state file is another process's, and maybe another version's: one that is not of the shape counts as none, and never stops the whole reading. */
function isFollowState(state: FollowState | null): state is FollowState {
  if (typeof state !== "object" || state === null) return false;
  const { checkedAt, behindSince, failure, head } = state;
  return isTime(checkedAt) && (behindSince === null || isTime(behindSince)) && (head === null || typeof head === "string") && (failure === null || isFailure(failure));
}

const isFailure = ({ since, step, reason }: Failure): boolean => isTime(since) && typeof step === "string" && typeof reason === "string";
const isTime = (value: unknown): boolean => typeof value === "string" && Number.isFinite(Date.parse(value));

const wordsOf = (faults: Fault[]): string => faults.map(({ reason }) => reason).join("; ");

function alertOf(box: string, faults: Fault[]): CopyAlert | null {
  if (faults.length === 0) return null;
  const since = faults.map((fault) => fault.since).reduce((first, next) => Date.parse(next) < Date.parse(first) ? next : first);
  return { box, condition: "off-build", since, check: "copy", reason: wordsOf(faults) };
}

/** Both copies on the control machine. The manifest is read from `/root/control`, so one that cannot be read is that copy's fault. PURE. */
export const judgeControlMachine = ({ control, jobs }: ControlMachineCopies, { now, manifestUnread }: { now: Date; manifestUnread: string | null }): CopyJudgement[] =>
  [judgeCopy(control, { now, manifestUnread, failureIsUrgent: true }), judgeCopy(jobs, { now })];

export const alertsIn = (judged: CopyJudgement[]): CopyAlert[] => judged.flatMap(({ alert }) => alert ?? []);

function readCopy(name: string, checkout: string, statePath: string): CopyReading {
  return { name, state: readState(statePath), pinsChangedAt: changedAt(join(checkout, "deploy-pins.json")) };
}

function changedAt(path: string): string | null {
  try { return statSync(path).mtime.toISOString(); } catch { return null; }
}

/** Read on the control machine. The arguments are for a test, which has no `/root`. */
export const readControlMachineCopies = ({ control = CONTROL_PLANE_CHECKOUT_PATH, jobs = SERVICE_CHECKOUT }: { control?: string; jobs?: string } = {}): ControlMachineCopies => ({
  control: readCopy(`control-machine:${CONTROL_PLANE_CHECKOUT_PATH}`, control, controlStatePath("control")),
  jobs: readCopy(`control-machine:${SERVICE_CHECKOUT}`, jobs, controlStatePath("fleet-jobs")),
});

const THIS_CHECKOUT = fileURLToPath(new URL("../../", import.meta.url));

/** The agents host's `fleet` command, when it is what is running; null in any other checkout, which nothing keeps on `main`. */
export function readInstalledCli(running: string = THIS_CHECKOUT): CopyReading | null {
  const installed = join(homedir(), ".atomaut/fleet-cli");
  return isSameFolder(running, installed) ? readCopy("agents-host:~/.atomaut/fleet-cli", installed, userStatePath("fleet-cli")) : null;
}

function isSameFolder(one: string, other: string): boolean {
  try { return realpathSync(one) === realpathSync(other); } catch { return false; }
}
