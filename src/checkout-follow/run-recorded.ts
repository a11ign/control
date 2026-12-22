import { StepFailure, messageOf } from "./failure.ts";
import { gitDirOf, gitIn, positionOf } from "./git.ts";
import type { Git } from "./git.ts";
import { takeCheckoutLock } from "./lock.ts";
import { readState, writeState } from "./state.ts";
import type { Failure, FollowState } from "./state.ts";

/** One copy of control: its name in the state file, where it is, and where its state goes. */
export type Copy = { copy: string; checkout: string; statePath: string };

export type Outcome =
  /** The copy is on `main` with its packages. `did` says what moved, or null when nothing had to. */
  | { kind: "current"; did: string | null }
  /** Left alone for now, and that is not a fault: a play or a job is running. An earlier failure stands. */
  | { kind: "waiting"; reason: string }
  /** Left alone because of the failure already recorded, which it is too soon to try again. */
  | { kind: "held" };

export type Attempt = { git: Git; gitDir: string; previous: FollowState | null };

/** Do `work` on a copy under its lock, write its state file, say what happened, and return the exit code: 0 when it is current or waiting, 1 otherwise. */
export function runRecorded(copy: Copy, work: (attempt: Attempt) => Outcome, { lockWaitSeconds }: { lockWaitSeconds?: number } = {}): number {
  const git = gitIn(copy.checkout);
  const gitDir = gitDirOf(git);
  const lock = takeCheckoutLock(gitDir, lockWaitSeconds);
  if (!lock) return complain(copy, "another follow holds the lock, checkout left alone");
  try {
    const previous = readState(copy.statePath);
    const result = attempt(() => work({ git, gitDir, previous }));
    const failure = failureAfter(result, previous?.failure ?? null);
    writeState(copy.statePath, { copy: copy.copy, ...whereItIs(git), failure, checkedAt: new Date().toISOString() });
    return report(copy, result, failure);
  } finally { lock.release(); }
}

function attempt(work: () => Outcome): Outcome | StepFailure {
  try { return work(); } catch (error) {
    if (error instanceof StepFailure) return error;
    throw error;
  }
}

/**
 * The failure to record. A failed PLAY stands until a play succeeds: it can have moved the tree and not restarted what runs from it, and a failed fetch written over it
 * would let the next run read that tree as current.
 */
function failureAfter(result: Outcome | StepFailure, before: Failure | null): Failure | null {
  if (!(result instanceof StepFailure)) return result.kind === "current" ? null : before;
  if (before?.step === "play" && result.step !== "play") return before;
  const at = new Date().toISOString();
  return { since: before?.since ?? at, at, step: result.step, reason: result.message };
}

function whereItIs(git: Git): Pick<FollowState, "head" | "target" | "behindSince"> {
  try {
    const { head, target, behindSince } = positionOf(git);
    return { head, target, behindSince };
  } catch { return { head: null, target: null, behindSince: null }; }
}

function report(copy: Copy, result: Outcome | StepFailure, failure: Failure | null): number {
  if (result instanceof StepFailure) return complain(copy, `${result.step} failed: ${result.message}`);
  if (result.kind === "held") return complain(copy, `not tried again yet after ${failure?.step} failed at ${failure?.at}: ${failure?.reason}`);
  const words = result.kind === "waiting" ? `${result.reason}, checkout left alone` : result.did;
  if (words) process.stdout.write(`follow main: ${copy.copy}: ${words}\n`);
  return 0;
}

function complain(copy: Copy, words: string): number {
  process.stderr.write(`follow main: ${copy.copy}: ${words}\n`);
  return 1;
}

/** An updater's `main`: whatever is not a step's failure (no checkout, a state file that cannot be written) is said in one line and is exit 1. */
export function exitCodeOf(run: () => number): number {
  try { return run(); } catch (error) {
    process.stderr.write(`follow main: ${messageOf(error)}\n`);
    return 1;
  }
}
