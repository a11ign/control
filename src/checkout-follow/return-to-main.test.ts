/** A11-1246: a checkout a deploy left on a branch is taken back to `main`, by `follow.ts` on a real repository after the real checkout step. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renameSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { checkoutStepCommand, parseCheckoutAnswer } from "../fleet-deploy-runs/checkout-step.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { follow } from "./follow.ts";
import { inSandbox, lockfile, withEnvOf, type Sandbox } from "./sandbox.fixture.ts";
import { DEPLOYED_FILE } from "./shared-checkout.ts";

/** The checkout step as a deploy sends it, moving the sandbox's checkout onto `ref`, with the command `fleet:deploy` runs. Its run has no claim, so it is ended at once. */
function deploy(box: Sandbox, ref: string, expected: string): void {
  const command = `cd ${box.checkout} && git fetch --quiet --all && git checkout --quiet ${ref} && git merge --ff-only --quiet ${expected}`;
  const sent = checkoutStepCommand({ mode: "move", command, expected, holder: "deploy", now: Date.now() });
  const encoded = sent.split(" ").at(-1)!;
  const at = (text: string): string => text.replaceAll(CONTROL_PLANE_CHECKOUT_PATH, box.checkout);
  const local = Buffer.from(at(Buffer.from(encoded, "base64").toString())).toString("base64");
  assert.equal(parseCheckoutAnswer(execFileSync("sh", ["-c", at(sent.replace(encoded, local))], { encoding: "utf8", env: box.env })).action, "moved");
  writeFileSync(join(box.checkout, "runs/checkout-passed.json"), "[]");
}

/** A branch pushed to origin, one commit past `main`. */
function pushBranch(box: Sandbox, files: Record<string, string> = { "branch.txt": "x" }): string {
  box.git(box.origin, "checkout", "--quiet", "-b", "trial");
  const tip = box.commit(box.origin, files);
  box.git(box.origin, "checkout", "--quiet", "main");
  return tip;
}

/** A deploy of the branch, after which `main` moves past the branch point. */
function leftOnBranch(box: Sandbox, files?: Record<string, string>): { branch: string; main: string } {
  const branch = pushBranch(box, files);
  deploy(box, "trial", branch);
  assert.equal(box.head(), branch, "positive control: the step put the checkout on the branch");
  const main = box.commit(box.origin, { "main.txt": "x", "pnpm-lock.yaml": lockfile(3) });
  box.forgetFetch();
  return { branch, main };
}

const currentBranch = (box: Sandbox): string => box.git(box.checkout, "rev-parse", "--abbrev-ref", "HEAD");

test("the deploy's branch cannot fast-forward once main has moved: the follower returns to main, with main's packages", () => inSandbox((box) => {
  const { main } = leftOnBranch(box);
  const run = box.follow();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /left a deploy's branch: moved [0-9a-f]+ to [0-9a-f]+ with its packages/);
  assert.deepEqual([box.head(), currentBranch(box), box.packages()], [main, "main", lockfile(3)]);
  assert.equal(box.state().failure, null);
}));

test("a deploy of main is followed as ever: no return, and a pipeline does not hold the fast-forward", () => inSandbox((box) => {
  box.git(box.origin, "checkout", "--quiet", "-b", "other");
  box.git(box.origin, "checkout", "--quiet", "main");
  const deployed = box.commit(box.origin, { "one.txt": "x" });
  deploy(box, "main", deployed);
  const next = box.commit(box.origin, { "two.txt": "x" });
  box.forgetFetch();
  box.program("systemctl", "case \"$*\" in *a11y-pipeline-*) echo a11y-pipeline-verify.service loaded active running x;; esac");
  const run = box.follow();
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /deploy's branch/);
  assert.equal(box.head(), next);
}));

test("once returned, the same commit checked out again is left as it is", () => inSandbox((box) => {
  const branch = pushBranch(box);
  deploy(box, "trial", branch);
  assert.equal(box.follow().status, 0);
  box.git(box.checkout, "checkout", "--quiet", "trial");
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), branch);
}));

test("a deploy whose move fails on a stale local branch keeps the record of the commit it is still on", () => inSandbox((box) => {
  const stale = pushBranch(box);
  deploy(box, "trial", stale);
  box.git(box.origin, "checkout", "--quiet", "trial");
  box.git(box.origin, "reset", "--quiet", "--hard", "main");
  const rewritten = box.commit(box.origin, { "rewritten.txt": "x" });
  box.git(box.origin, "checkout", "--quiet", "main");
  assert.throws(() => deploy(box, "trial", rewritten));
  assert.equal(box.head(), stale, "positive control: the failed move left the checkout on the old tip");
  assert.equal(JSON.parse(readFileSync(join(box.checkout, DEPLOYED_FILE), "utf8")).commit, stale);
}));

test("a branch that still holds all of main is left too", () => inSandbox((box) => {
  const main = box.head();
  deploy(box, "trial", pushBranch(box));
  const run = box.follow();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /packages unchanged/);
  assert.deepEqual([box.head(), currentBranch(box)], [main, "main"]);
}));

test("a move cut short before its merge leaves an ancestor of the record, which is returned too", () => inSandbox((box) => {
  const main = box.head();
  const first = pushBranch(box);
  deploy(box, "trial", first);
  box.git(box.origin, "checkout", "--quiet", "trial");
  const second = box.commit(box.origin, { "more.txt": "x" });
  box.git(box.origin, "checkout", "--quiet", "main");
  writeFileSync(join(box.checkout, DEPLOYED_FILE), JSON.stringify({ commit: second }));
  box.git(box.checkout, "fetch", "--quiet", "--all");
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), main);
}));

test("--ref=HEAD merges the branch into the machine's local main, which is returned", () => inSandbox((box) => {
  const branch = pushBranch(box);
  deploy(box, "HEAD", branch);
  assert.deepEqual([box.head(), currentBranch(box)], [branch, "main"]);
  const main = box.commit(box.origin, { "main.txt": "x" });
  box.forgetFetch();
  assert.equal(box.follow().status, 0);
  assert.deepEqual([box.head(), currentBranch(box)], [main, "main"]);
}));

test("a pipeline runs from the branch: the checkout stays until it has ended", () => inSandbox((box) => {
  const { branch, main } = leftOnBranch(box);
  box.program("systemctl", "case \"$*\" in *a11y-pipeline-*) echo a11y-pipeline-verify.service loaded active running x;; esac");
  const run = box.follow();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /a pipeline is running \(a11y-pipeline-verify\.service\)/);
  assert.deepEqual([box.head(), box.state().waiting, box.state().failure], [branch, "play-running", null]);
  box.plays();
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), main);
}));

test("a pipeline that starts while the packages install stops the return", () => inSandbox((box) => {
  const { branch } = leftOnBranch(box);
  const systemctl = join(box.root, "bin/systemctl");
  box.installs({ then: `printf '#!/bin/sh\\ncase "$*" in *pipeline*) echo a11y-pipeline-verify.service x;; esac\\n' > ${systemctl}` });
  const run = box.follow();
  assert.match(run.stdout, /a pipeline is running/);
  assert.equal(box.calls("corepack").length, 1, "positive control: the install had run");
  assert.equal(box.head(), branch);
}));

test("without the record, or with one of another commit, a diverged checkout is refused as before", () => inSandbox((box) => {
  const { branch } = leftOnBranch(box);
  writeFileSync(join(box.checkout, DEPLOYED_FILE), JSON.stringify({ commit: box.git(box.origin, "rev-parse", "main") }));
  assert.equal(box.follow().status, 1);
  assert.deepEqual([box.head(), box.state().failure?.step], [branch, "fast-forward"]);
}));

test("a deploy record that cannot be read leaves the branch and is a failure", () => inSandbox((box) => {
  const { branch } = leftOnBranch(box);
  writeFileSync(join(box.checkout, DEPLOYED_FILE), "{");
  assert.equal(box.follow().status, 1);
  assert.deepEqual([box.head(), box.state().failure?.step], [branch, "fast-forward"]);
}));

test("local main holds a commit origin has not: refused, and nothing is lost", () => inSandbox((box) => {
  box.git(box.checkout, "checkout", "--quiet", "-b", "aside");
  box.git(box.checkout, "checkout", "--quiet", "main");
  const only = box.commit(box.checkout, { "only-here.txt": "x" });
  box.git(box.checkout, "checkout", "--quiet", "aside");
  const { branch } = leftOnBranch(box);
  const run = box.follow();
  assert.equal(run.status, 1);
  assert.match(run.stderr, new RegExp(`local main holds ${only}, which no branch of origin has`));
  assert.deepEqual([box.head(), box.git(box.checkout, "rev-parse", "main")], [branch, only]);
}));

test("a local change in the way of the return is refused and kept", () => inSandbox((box) => {
  const { branch } = leftOnBranch(box);
  writeFileSync(join(box.checkout, "pnpm-lock.yaml"), "edited by hand\n");
  assert.equal(box.follow().status, 1);
  assert.deepEqual([box.head(), box.state().failure?.step], [branch, "move"]);
  assert.equal(readFileSync(join(box.checkout, "pnpm-lock.yaml"), "utf8"), "edited by hand\n");
}));

/** The second rename puts the new packages in: refusing it fails the swap after the tree has moved. */
function followWithFailingSwap(box: Sandbox): number {
  let renames = 0;
  const rename: typeof renameSync = (from, to) => {
    renames += 1;
    if (renames === 2) throw new Error("EIO: no rename today");
    renameSync(from, to);
  };
  return withEnvOf(box, () => follow({ copy: "control", checkout: box.checkout, statePath: box.statePath("control"), rename }));
}

for (const [from, ref] of [["the branch", "trial"], ["local main", "HEAD"], ["a detached HEAD", "--detach origin/trial"]] as const) {
  test(`the swap fails on the return from ${from}: branch, commit, local main and packages are as before`, () => inSandbox((box) => {
    const branch = pushBranch(box);
    deploy(box, ref, branch);
    box.commit(box.origin, { "pnpm-lock.yaml": lockfile(3) });
    box.forgetFetch();
    const before = [box.head(), currentBranch(box), box.git(box.checkout, "rev-parse", "main")];
    assert.equal(followWithFailingSwap(box), 1);
    assert.deepEqual([box.head(), currentBranch(box), box.git(box.checkout, "rev-parse", "main")], before);
    assert.equal(box.packages(), lockfile(1));
    assert.deepEqual([box.state().failure?.step, box.state().failure?.reason], ["swap", "EIO: no rename today"]);
  }));
}

test("a checkout with no local main gets none back when the swap fails", () => inSandbox((box) => {
  const branch = pushBranch(box);
  deploy(box, "--detach origin/trial", branch);
  box.git(box.checkout, "branch", "--quiet", "-D", "main");
  box.commit(box.origin, { "pnpm-lock.yaml": lockfile(3) });
  box.forgetFetch();
  assert.equal(followWithFailingSwap(box), 1);
  assert.deepEqual([box.head(), box.state().failure?.step], [branch, "swap"]);
  assert.equal(box.git(box.checkout, "branch", "--list", "main"), "");
}));
