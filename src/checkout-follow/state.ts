import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Step } from "./failure.ts";

/** `since`: when this copy began to fail. `at`: the last attempt that failed. `commit`: the one whose packages could not be put in place, or, for a copy behind a link, whose play failed. */
export type Failure = { since: string; at: string; step: Step; reason: string; commit: string | null };

/** What a copy's updater last found, one file for each copy. `head` and `target` are null when git could not say. */
export type FollowState = {
  copy: string;
  head: string | null;
  target: string | null;
  behindSince: string | null;
  failure: Failure | null;
  /** The commit the copy was on when its play started, from then until a play succeeds; null for a copy no play moves. */
  unfinishedPlayFrom: string | null;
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

export function writeState(path: string, state: FollowState): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 1)}\n`);
  renameSync(temp, path);
}
