import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { during } from "./failure.ts";
import { sandboxGitEnv } from "./git-safe-env.ts";

const GIT_TIMEOUT_MS = 60_000;

/** `git` in one checkout. An appliance's checkout, so no repository hook runs on it. */
export type Git = {
  /** The command's stdout, untrimmed; throws with git's own words when it fails. */
  read: (...args: string[]) => string;
  succeeds: (...args: string[]) => boolean;
};

export function gitIn(checkout: string): Git {
  const run = (args: string[]) => spawnSync("git", ["-c", "core.hooksPath=a11y-no-hooks", "-C", checkout, ...args],
    { encoding: "utf8", env: sandboxGitEnv(), timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  return {
    read: (...args) => {
      const done = run(args);
      if (done.error || done.status !== 0) throw new Error(`git ${args[0]}: ${done.error?.message ?? (done.stderr.trim() || `exited ${done.status}`)}`);
      return done.stdout;
    },
    succeeds: (...args) => run(args).status === 0,
  };
}

export const gitDirOf = (git: Git): string => git.read("rev-parse", "--absolute-git-dir").trim();
/** The git directory every worktree of one repository shares; an ordinary checkout's own `.git`. */
export const gitCommonDirOf = (git: Git): string => git.read("rev-parse", "--path-format=absolute", "--git-common-dir").trim();

/** Fetch `main`, unless a fetch ran within `unlessWithinMs`: auto-off's own guard fetches every minute, and its tick runs every ten seconds. */
export function fetchMain(git: Git, { unlessWithinMs }: { unlessWithinMs: number }): void {
  during("fetch", () => {
    if (fetchAgeMs(git) >= unlessWithinMs) git.read("fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main");
  });
}

function fetchAgeMs(git: Git): number {
  try { return Date.now() - statSync(join(gitDirOf(git), "FETCH_HEAD")).mtimeMs; } catch { return Infinity; }
}

export type Position = {
  head: string;
  /** `origin/main`, as last fetched. */
  target: string;
  /** `current` holds everything on `main` (it may hold more: a commit a deploy put there); `diverged` lacks some of it and has commits of its own. */
  relation: "current" | "behind" | "diverged";
  /** When the oldest commit of `main` that the checkout lacks was made; null when it lacks none. */
  behindSince: string | null;
};

export function positionOf(git: Git): Position {
  const head = git.read("rev-parse", "HEAD").trim();
  const target = git.read("rev-parse", "origin/main").trim();
  if (git.succeeds("merge-base", "--is-ancestor", target, head)) return { head, target, relation: "current", behindSince: null };
  const lacking = git.read("log", "--first-parent", "--reverse", "--format=%ct", `${head}..${target}`).split("\n");
  return {
    head, target,
    relation: git.succeeds("merge-base", "--is-ancestor", head, target) ? "behind" : "diverged",
    behindSince: new Date(Number(lacking[0]) * 1000).toISOString(),
  };
}

/** Where the checkout stands, refusing one that cannot fast-forward: it is left standing for a person and never forced. */
export function followablePosition(git: Git): Position {
  return during("fast-forward", () => {
    const position = positionOf(git);
    if (position.relation === "diverged") throw new Error(`${position.head} has commits that are not on main, so it cannot fast-forward to ${position.target}`);
    return position;
  });
}
