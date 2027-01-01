/**
 * MOVE THIS CHECKOUT TO `main` TOGETHER WITH ITS PACKAGES, OR NOT AT ALL (A11-839).
 *
 *     node --import <tsx> /root/control/src/checkout-follow/follow.ts
 *
 * The control machine's units run it before they read `/root/control`. On 2026-12-22 a unit fast-forwarded that checkout over a pin change and installed nothing, so the
 * code asked for one worker version, the packages held another, and every fleet check that reads the manifest failed.
 *
 * A deploy moves this checkout too. Every change here is made under the checkout step's lock, and waits for a run that has passed the step (A11-1246). A checkout a
 * deploy left on a branch is taken back to `main` (`return-to-main.ts`).
 *
 * The packages are installed in a staging folder BEFORE the tree moves: a failed install has moved nothing. Whether to install is read from a mark in `node_modules`,
 * not from what changed between two commits, so a tree that something else moved without installing is repaired too.
 *
 * It imports Node's built-ins and this folder only, because it has to run when the installed packages are the broken part. Exit 0: the tree is on `main` with its
 * packages, or a play or a run has it and it was left alone. Exit 1: anything else, with the reason on stderr and in the state file.
 */
import { realpathSync } from "node:fs";
import type { renameSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StepFailure, during, messageOf, onBehalfOf } from "./failure.ts";
import { fetchMain, followablePosition, positionOf } from "./git.ts";
import type { Git } from "./git.ts";
import { installInto, installedMark, lockfileMark, swapPackages, withStaging } from "./packages.ts";
import { pipelinesInFlight, playsInFlight } from "./plays.ts";
import { isOnDeploysBranch, requireNothingOnlyOnLocalMain, returnToMain } from "./return-to-main.ts";
import { exitCodeOf, runRecorded } from "./run-recorded.ts";
import type { Attempt, Copy, Outcome } from "./run-recorded.ts";
import { forgetDeployed, passedRuns, takeStepLock } from "./shared-checkout.ts";
import { controlStatePath } from "./state.ts";
import type { FollowState } from "./state.ts";

const FETCH_EVERY_MS = 60_000;
/** A commit whose packages could not be put in place is tried again after this long, and not at every ten-second tick. A new commit is tried at once. */
const RETRY_AFTER_MS = 10 * 60_000;
/** The checkout step's lock is held for as long as its move and install take; a follow that cannot have it this soon leaves the move to a later run. */
const STEP_LOCK_WAIT_SECONDS = 10;

export type FollowOptions = Copy & {
  lockWaitSeconds?: number;
  stepLockWaitSeconds?: number;
  /** Only a test hands one over, to fail the swap. */
  rename?: typeof renameSync;
};

export const follow = (options: FollowOptions): number =>
  runRecorded(options, (attempt) => followMain(options, attempt), { lockWaitSeconds: options.lockWaitSeconds });

/** Where this run found the checkout and where it is to put it. `offBranch`: it is on a deploy's branch, and `wanted` is `main`. */
type Move = { head: string; wanted: string; offBranch: boolean };
type Waiting = Extract<Outcome, { kind: "waiting" }>;

function followMain(options: FollowOptions, { git, gitDir, previous }: Attempt): Outcome {
  const { checkout, rename } = options;
  // A fetch that failed stamps `FETCH_HEAD` all the same, so after one the stamp says nothing.
  const unlessWithinMs = previous?.failure?.step === "fetch" || previous?.mainUnseen ? 0 : FETCH_EVERY_MS;
  const reading = readerOf(checkout);
  if (reading) return { ...reading, mainUnseen: !sawMain(git, unlessWithinMs) };
  fetchMain(git, { unlessWithinMs });
  const move = moveFrom(git, checkout);
  const held = move.offBranch ? returnHeld(git) : null;
  if (held) return held;
  const { head, wanted, offBranch } = move;
  const packagesAreRight = during("install", () => lockfileMark(git, wanted)) === installedMark(checkout);
  /** Said once the tree and the packages are both in place. */
  const done = (what: string): Outcome => {
    if (!offBranch) return { kind: "current", did: what };
    forgetDeployed(checkout);
    return { kind: "current", did: `left a deploy's branch: ${what}` };
  };

  if (packagesAreRight) {
    if (wanted === head) return { kind: "current", did: null };
    return underStepLock(options, { git, move }, () => {
      moveTree(git, move);
      return done(`moved ${head} to ${wanted}, packages unchanged`);
    });
  }
  if (failedLately(previous, wanted)) return { kind: "held" };
  return onBehalfOf(wanted, () => withStaging(gitDir, (staging) => {
    during("install", () => installInto(staging, git, wanted));
    // An install takes seconds, and a run may have passed the step or a play started in them.
    return underStepLock(options, { git, move }, () => {
      const goBack = moveTree(git, move);
      swapOrGoBack({ before: head, goBack, swap: () => swapPackages(checkout, staging, rename) });
      return done(wanted === head ? `installed the packages of ${head}` : `moved ${head} to ${wanted} with its packages`);
    });
  }));
}

function moveFrom(git: Git, checkout: string): Move {
  const position = during("fast-forward", () => positionOf(git));
  const { head, target } = position;
  if (isOnDeploysBranch(git, checkout, position)) return { head, wanted: target, offBranch: true };
  const { relation } = followablePosition(git);
  return { head, wanted: relation === "behind" ? target : head, offBranch: false };
}

/** What reads the checkout now, as a reason to leave it: a running play, or a run that has passed the checkout step and may not have started its play. */
function readerOf(checkout: string): Waiting | null {
  const playing = playsInFlight();
  if (playing.length) return waitingFor(`a play is running (${playing.join(", ")})`);
  const passed = during("plays", () => passedRuns(checkout));
  return passed.length ? waitingFor(`a run has passed the checkout step (${passed.join(", ")})`) : null;
}

/** What holds a return from a deploy's branch beyond what holds any move. Throws when the return would drop a commit. */
function returnHeld(git: Git): Waiting | null {
  const pipelines = pipelinesInFlight();
  if (pipelines.length) return waitingFor(`a pipeline is running (${pipelines.join(", ")})`);
  requireNothingOnlyOnLocalMain(git);
  return null;
}

const waitingFor = (reason: string): Waiting => ({ kind: "waiting", wait: "play-running", reason });

/** Every change to the checkout is made under the step's lock, after asking again: no run passes the step between the answer and the change. */
function underStepLock({ checkout, stepLockWaitSeconds = STEP_LOCK_WAIT_SECONDS }: FollowOptions, { git, move }: { git: Git; move: Move }, change: () => Outcome): Outcome {
  const lock = during("move", () => takeStepLock(checkout, stepLockWaitSeconds));
  if (!lock) return waitingFor("a run holds the checkout step's lock");
  try {
    const held = readerOf(checkout) ?? (move.offBranch ? returnHeld(git) : null);
    if (held) return held;
    const now = during("move", () => git.read("rev-parse", "HEAD").trim());
    if (now !== move.head) return waitingFor(`a run moved the checkout from ${move.head} to ${now}`);
    return change();
  } finally { lock.release(); }
}

/** A fetch moves no file, so it is safe under a play, and how far behind the copy is stays true. One that fails is no failure: the copy is waiting either way. */
function sawMain(git: Git, unlessWithinMs: number): boolean {
  try {
    fetchMain(git, { unlessWithinMs });
    return true;
  } catch { return false; }
}

function failedLately(previous: FollowState | null, commit: string): boolean {
  const failure = previous?.failure;
  return failure?.commit === commit && Math.abs(Date.now() - Date.parse(failure.at)) < RETRY_AFTER_MS;
}

/** `--ff-only`, except off a deploy's branch. It is read back, in case something moved the tree that takes no lock. Returns what takes the tree back. */
function moveTree(git: Git, { head, wanted, offBranch }: Move): () => void {
  return during("move", () => {
    const goBack = offBranch ? returnToMain(git, wanted) : fastForward(git, { from: head, to: wanted });
    const now = git.read("rev-parse", "HEAD").trim();
    if (now !== wanted) throw new Error(`the checkout is on ${now}, moved by something else while ${wanted} was being installed`);
    return goBack;
  });
}

/** `--keep` refuses rather than discard a local change. */
function fastForward(git: Git, { from, to }: { from: string; to: string }): () => void {
  git.read("merge", "--ff-only", "--quiet", to);
  return () => { git.read("reset", "--keep", "--quiet", from); };
}

/** New code never stays beside old packages: a swap that fails takes the tree back too. */
function swapOrGoBack({ before, goBack, swap }: { before: string; goBack: () => void; swap: () => void }): void {
  try { swap(); } catch (error) {
    try { goBack(); } catch (undo) {
      throw new StepFailure("swap", `${messageOf(error)}; and the tree could not be taken back to ${before}: ${messageOf(undo)}`);
    }
    throw new StepFailure("swap", messageOf(error));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  process.exitCode = exitCodeOf(() => follow({ copy: "control", checkout: fileURLToPath(new URL("../../", import.meta.url)), statePath: controlStatePath("control") }));
}
