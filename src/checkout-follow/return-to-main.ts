/**
 * TAKE THE CHECKOUT OFF A DEPLOY'S BRANCH (A11-1246). `fleet:deploy --ref=<branch>` puts the control machine on that branch, which cannot fast-forward once `main`
 * has moved past its branch point. Only what the checkout step recorded is taken back: any other commit of its own is left standing for a person.
 */
import { during } from "./failure.ts";
import type { Git } from "./git.ts";
import { deployedCommit } from "./shared-checkout.ts";

const LOCAL_MAIN = "refs/heads/main";

const isAncestor = (git: Git, commit: string, of: string): boolean => git.succeeds("merge-base", "--is-ancestor", commit, of);

/** `head` has commits that are not on `main`, and a deploy put them there. A move cut short between its checkout and its merge leaves an ancestor of the record. */
export function isOnDeploysBranch(git: Git, checkout: string, { head, target }: { head: string; target: string }): boolean {
  if (isAncestor(git, head, target)) return false;
  return during("fast-forward", () => {
    const deployed = deployedCommit(checkout);
    return deployed !== null && isAncestor(git, head, deployed);
  });
}

const localMain = (git: Git): string | null => git.succeeds("rev-parse", "--verify", "--quiet", LOCAL_MAIN) ? git.read("rev-parse", LOCAL_MAIN).trim() : null;

/** The return resets local `main`, which must not drop a commit that is nowhere else. */
export function requireNothingOnlyOnLocalMain(git: Git): void {
  during("fast-forward", () => {
    if (localMain(git) === null) return;
    const only = git.read("rev-list", LOCAL_MAIN, "--not", "--remotes=origin").split("\n").filter(Boolean);
    if (only.length) throw new Error(`local main holds ${only[0]}, which no branch of origin has, so it is not reset`);
  });
}

/** Put the checkout on `main` at `commit`, without force: git refuses when a local change is in the way. Returns what puts the branch, the tree and `main` back. */
export function returnToMain(git: Git, commit: string): () => void {
  const head = git.read("rev-parse", "HEAD").trim();
  const branch = git.succeeds("symbolic-ref", "--quiet", "HEAD") ? git.read("symbolic-ref", "--short", "HEAD").trim() : null;
  const mainBefore = localMain(git);
  during("move", () => { git.read("checkout", "--quiet", "-B", "main", commit); });
  return () => {
    if (branch === "main") {
      git.read("checkout", "--quiet", "-B", "main", head);
      return;
    }
    git.read("checkout", "--quiet", ...(branch === null ? ["--detach", head] : [branch]));
    if (mainBefore === null) git.read("branch", "--quiet", "-D", "main");
    else git.read("branch", "--force", "main", mainBefore);
  };
}
