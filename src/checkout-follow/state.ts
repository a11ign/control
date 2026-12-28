import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { STEPS } from "./failure.ts";
import type { Step } from "./failure.ts";

/** `since`: when this copy began to fail. `at`: the last attempt that failed. `commit`: the one whose packages could not be put in place, or, for a copy behind a link, whose play failed. */
export type Failure = { since: string; at: string; step: Step; reason: string; commit: string | null };

/** What an updater leaves a copy alone for, with no fault in it. */
export const WAITS = ["play-running", "jobs-running"] as const;
export type Wait = (typeof WAITS)[number];

/** What a copy's updater last found, one file for each copy. `head` and `target` are null when git could not say. */
export type FollowState = {
  copy: string;
  head: string | null;
  target: string | null;
  behindSince: string | null;
  failure: Failure | null;
  /** The commit the copy was on when its play started, from then until a play succeeds; null for a copy no play moves. */
  unfinishedPlayFrom: string | null;
  /** What the last run left the copy alone for. A state file from before A11-1068 has no such field, which reads as null. */
  waiting?: Wait | null;
  /** A play is under way: written before it starts, and gone once the run that started it has ended. */
  moving?: boolean;
  /** The last run left the copy alone and its fetch failed, so `target` and `behindSince` may be old. */
  mainUnseen?: boolean;
  checkedAt: string;
};

/** The control machine's state files, outside every checkout, so a re-clone cannot take them. The units name it as their `StateDirectory`. */
export const CONTROL_STATE_DIR = "/var/lib/a11y-checkout-follow";
export const STATE_DIR_ENV = "A11Y_CHECKOUT_FOLLOW_DIR";

export const controlStatePath = (copy: string): string => join(process.env[STATE_DIR_ENV] || CONTROL_STATE_DIR, `${copy}.json`);
/** The agents host runs its updater as a user, who has no `/var/lib`. */
export const userStatePath = (copy: string): string => join(process.env[STATE_DIR_ENV] || join(homedir(), ".local/state/a11ign"), `${copy}.json`);

/** The last state, or null when there is none that can be read: the next one is then written as a first. */
export function readState(path: string): FollowState | null {
  try { return JSON.parse(readFileSync(path, "utf8")) as FollowState; } catch { return null; }
}

/** A state file is another process's, and maybe another version's: one that is not of the shape counts as none, and never stops the whole reading. */
export function isFollowState(state: FollowState | null): state is FollowState {
  if (typeof state !== "object" || state === null) return false;
  const { checkedAt, behindSince, failure, head } = state;
  return isTime(checkedAt) && (behindSince === null || isTime(behindSince)) && (head === null || typeof head === "string") && (failure === null || isFailure(failure));
}

const isFailure = (failure: Failure): boolean =>
  typeof failure === "object" && isTime(failure.since) && typeof failure.step === "string" && typeof failure.reason === "string";
const isTime = (value: unknown): boolean => typeof value === "string" && Number.isFinite(Date.parse(value));

/**
 * `readState` for a reader that turns a state's words into labels: null unless the file is of the shape and each word is one this version knows. `isFollowState` does not
 * ask that, because an alert shows a failure's words whatever they are, and another version's step must not make a copy read as having no record.
 */
export function readCheckedState(path: string): FollowState | null {
  const state = readState(path);
  return isFollowState(state) && hasKnownWords(state) ? state : null;
}

const hasKnownWords = ({ failure, waiting }: FollowState): boolean =>
  (failure === null || STEPS.includes(failure.step)) && (!waiting || WAITS.includes(waiting));

export function writeState(path: string, state: FollowState): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 1)}\n`);
  renameSync(temp, path);
}
