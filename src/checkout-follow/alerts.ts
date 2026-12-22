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
import type { FollowState } from "./state.ts";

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

type Fault = { since: string; reason: string; listed: boolean };
type JudgeOptions = {
  now: Date;
  /** Every fleet check reads this copy, so its failed follow is listed at once. */
  failureIsUrgent?: boolean;
  /** Why the manifest could not be read from this copy, or null. */
  manifestUnread?: string | null;
};

/** What is wrong with a copy, and whether the board is told. PURE. */
export function judgeCopy({ name, state: found, pinsChangedAt }: CopyReading, { now, failureIsUrgent = false, manifestUnread = null }: JudgeOptions): CopyJudgement {
  const overdue = (since: string): boolean => now.getTime() - Date.parse(since) > COPY_OVERDUE_MS;
  const state = found && Number.isFinite(Date.parse(found.checkedAt)) ? found : null;
  const undated = pinsChangedAt ?? now.toISOString();
  const { failure = null, behindSince = null } = state ?? {};

  const faults: Fault[] = [];
  if (manifestUnread !== null) faults.push({ since: failure?.since ?? undated, reason: `the manifest could not be read: ${oneLine(manifestUnread)}`, listed: true });
  if (state === null) faults.push({ since: undated, reason: "its updater has left no record that can be read", listed: true });
  else if (overdue(state.checkedAt)) faults.push({ since: state.checkedAt, reason: `its updater last ran at ${state.checkedAt}`, listed: true });
  if (failure) faults.push({ since: failure.since, reason: `${failure.step} failed: ${withoutAddresses(failure.reason, [])}`, listed: failureIsUrgent || overdue(failure.since) });

  const behind: Fault[] = behindSince === null ? [] : [{ since: behindSince, reason: `behind main since ${behindSince}`, listed: overdue(behindSince) }];
  return {
    status: { copy: name, commit: state?.head ?? null, behindSince, failure: faults.length ? wordsOf(faults) : null },
    alert: alertOf(name, [...faults, ...behind].filter(({ listed }) => listed)),
  };
}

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
