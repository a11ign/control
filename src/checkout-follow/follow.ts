/**
 * MOVE THIS CHECKOUT TO `main` TOGETHER WITH ITS PACKAGES, OR NOT AT ALL (A11-839).
 *
 *     node --import <tsx> /root/control/src/checkout-follow/follow.ts
 *
 * The control machine's units run it before they read `/root/control`. On 2026-12-22 a unit fast-forwarded that checkout over a pin change and installed nothing, so the
 * code asked for one worker version, the packages held another, and every fleet check that reads the manifest failed.
 *
 * The packages are installed in a staging folder BEFORE the tree moves: a failed install has moved nothing. Whether to install is read from a mark in `node_modules`,
 * not from what changed between two commits, so a tree that something else moved without installing is repaired too.
 *
 * It imports Node's built-ins and this folder only, because it has to run when the installed packages are the broken part. Exit 0: the tree is on `main` with its
 * packages, or a play is running and it was left alone. Exit 1: anything else, with the reason on stderr and in the state file.
 */
import { realpathSync } from "node:fs";
import type { renameSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StepFailure, during, messageOf, onBehalfOf } from "./failure.ts";
import { fetchMain, followablePosition } from "./git.ts";
import type { Git } from "./git.ts";
import { installInto, installedMark, lockfileMark, swapPackages, withStaging } from "./packages.ts";
import { playsInFlight } from "./plays.ts";
import { exitCodeOf, runRecorded } from "./run-recorded.ts";
import type { Attempt, Copy, Outcome } from "./run-recorded.ts";
import { controlStatePath } from "./state.ts";
import type { FollowState } from "./state.ts";

const FETCH_EVERY_MS = 60_000;
/** A commit whose packages could not be put in place is tried again after this long, and not at every ten-second tick. A new commit is tried at once. */
const RETRY_AFTER_MS = 10 * 60_000;

export type FollowOptions = Copy & {
  lockWaitSeconds?: number;
  /** Only a test hands one over, to fail the swap. */
  rename?: typeof renameSync;
};

export const follow = (options: FollowOptions): number =>
  runRecorded(options, (attempt) => followMain(options, attempt), { lockWaitSeconds: options.lockWaitSeconds });

function followMain({ checkout, rename }: FollowOptions, { git, gitDir, previous }: Attempt): Outcome {
  // A fetch that failed stamps `FETCH_HEAD` all the same, so after one the stamp says nothing.
  const unlessWithinMs = previous?.failure?.step === "fetch" || previous?.mainUnseen ? 0 : FETCH_EVERY_MS;
  const playing = playsInFlight();
  if (playing.length) return { ...playIsRunning(playing), mainUnseen: !sawMain(git, unlessWithinMs) };
  fetchMain(git, { unlessWithinMs });
  const { head, target, relation } = followablePosition(git);
  const wanted = relation === "behind" ? target : head;
  const packagesAreRight = during("install", () => lockfileMark(git, wanted)) === installedMark(checkout);

  if (packagesAreRight) {
    if (wanted === head) return { kind: "current", did: null };
    moveTree(git, wanted);
    return { kind: "current", did: `moved ${head} to ${wanted}, packages unchanged` };
  }
  if (failedLately(previous, wanted)) return { kind: "held" };
  return onBehalfOf(wanted, () => withStaging(gitDir, (staging) => {
    during("install", () => installInto(staging, git, wanted));
    // An install takes seconds, and a play may have started in them.
    const started = playsInFlight();
    if (started.length) return playIsRunning(started);
    moveTree(git, wanted);
    swapOrGoBack({ git, before: head, swap: () => swapPackages(checkout, staging, rename) });
    return { kind: "current", did: wanted === head ? `installed the packages of ${head}` : `moved ${head} to ${wanted} with its packages` };
  }));
}

/** A fetch moves no file, so it is safe under a play, and how far behind the copy is stays true. One that fails is no failure: the copy is waiting either way. */
function sawMain(git: Git, unlessWithinMs: number): boolean {
  try {
    fetchMain(git, { unlessWithinMs });
    return true;
  } catch { return false; }
}

const playIsRunning = (units: string[]): Extract<Outcome, { kind: "waiting" }> => ({ kind: "waiting", wait: "play-running", reason: `a play is running (${units.join(", ")})` });

function failedLately(previous: FollowState | null, commit: string): boolean {
  const failure = previous?.failure;
  return failure?.commit === commit && Math.abs(Date.now() - Date.parse(failure.at)) < RETRY_AFTER_MS;
}

/** `--ff-only`, never a checkout. It is read back, because a deploy may have moved the tree past `commit` since it was chosen, and the staged packages are `commit`'s. */
function moveTree(git: Git, commit: string): void {
  during("move", () => {
    git.read("merge", "--ff-only", "--quiet", commit);
    const now = git.read("rev-parse", "HEAD").trim();
    if (now !== commit) throw new Error(`the checkout is on ${now}, moved by something else while ${commit} was being installed`);
  });
}

/** New code never stays beside old packages: a swap that fails takes the tree back too. `--keep` refuses rather than discard a local change. */
function swapOrGoBack({ git, before, swap }: { git: Git; before: string; swap: () => void }): void {
  try { swap(); } catch (error) {
    try { git.read("reset", "--keep", "--quiet", before); } catch (undo) {
      throw new StepFailure("swap", `${messageOf(error)}; and the tree could not be taken back to ${before}: ${messageOf(undo)}`);
    }
    throw new StepFailure("swap", messageOf(error));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  process.exitCode = exitCodeOf(() => follow({ copy: "control", checkout: fileURLToPath(new URL("../../", import.meta.url)), statePath: controlStatePath("control") }));
}
