/**
 * WHICH COMMIT A TRIAL IS PUT ON OR TAKEN OFF FROM (A11-1154). The control machine's checkout follows `main` between the two plays of a command, and a
 * worker's copy of control is as old as its ticket, so a copy with no changes of its own does not decide the commit: the control machine does.
 * A copy with commits of its own is sent as before (`shippableRefOrExit` refuses one origin does not have), and uncommitted changes are refused here,
 * since running another commit would drop them without a word.
 */
import type { Git } from "../checkout-follow/git.ts";

export type Facts = {
  /** Uncommitted paths that are a change of this copy's own. */
  dirty: string[];
  /** Whether the commit asked for (`--ref`, else `HEAD`) has commits `origin/main` has not. */
  ownCommits: boolean;
};

export type Choice = { kind: "control-machine" } | { kind: "this-copy" } | { kind: "refused"; message: string };

export function chooseCommit({ dirty, ownCommits }: Facts): Choice {
  if (dirty.length) {
    return { kind: "refused", message: "REFUSING: this copy of control has changes that are not committed, and so are not on origin:\n"
      + dirty.map((path) => `  ${path}\n`).join("") + "Commit and push them, to run them from your branch, or take them out." };
  }
  return { kind: ownCommits ? "this-copy" : "control-machine" };
}

/** Untracked files count only where a run reads them: a clone may hold an untracked `runs/`. `inventory.yml` holds host addresses and is never committed. */
const countsUntracked = (path: string): boolean => /^(src|ansible)\//.test(path) && path !== "ansible/inventory.yml";

/** `git status --porcelain -z --no-renames`: each entry is two letters, a space and the path. */
export const ownChanges = (status: string): string[] =>
  status.split("\0").filter(Boolean).flatMap((entry) => {
    const path = entry.slice(3);
    return entry.startsWith("??") && !countsUntracked(path) ? [] : [path];
  });

/** The facts of the copy at `git`, after a fetch. A `ref` that does not resolve counts as the copy's own, so the usual route refuses it by name. */
export function readFacts(git: Git, ref: string): Facts {
  git.read("fetch", "--quiet", "origin");
  const dirty = ownChanges(git.read("status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"));
  const known = git.succeeds("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  return { dirty, ownCommits: !known || Number(git.read("rev-list", "--count", `origin/main..${ref}`)) > 0 };
}
