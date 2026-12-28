/** `/root/control` moves together with its packages or not at all (A11-839): `follow.ts`, run as a unit runs it, on a real repository. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LAUNCHABLE_PLAYBOOK_NAMES } from "../fleet-auto-off.ts";
import { follow } from "./follow.ts";
import { takeCheckoutLock } from "./lock.ts";
import { PLAYS_THAT_HOLD_THE_CHECKOUT } from "./plays.ts";
import { inSandbox, lockfile, withEnvOf } from "./sandbox.fixture.ts";

const MINUTE = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

test("the lockfile changed: the packages are installed while the tree is still old, then the tree and the packages are both the new ones", () => inSandbox((box) => {
  const old = box.head();
  const next = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  const run = box.follow();
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(box.calls("corepack"), [`corepack pnpm install --frozen-lockfile --ignore-scripts --prod in a11y-follow-staging at ${old}`]);
  assert.equal(box.head(), next);
  assert.equal(box.packages(), lockfile(2));
  assert.equal(box.leftovers(), false, "no staging folder and a clean git status");
  const { checkedAt, ...state } = box.state();
  assert.deepEqual(state, { copy: "control", head: next, target: next, behindSince: null, failure: null, unfinishedPlayFrom: null, waiting: null, moving: false, mainUnseen: false });
  assert.ok(Date.now() - Date.parse(checkedAt) < MINUTE);
  assert.equal(box.follow().status, 0);
  assert.equal(box.calls("corepack").length, 1, "the next run finds its mark and installs nothing");
}));

test("the lockfile did not change: the tree moves and nothing is installed", () => inSandbox((box) => {
  const next = box.commit(box.origin, { "other.txt": "x" });
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), next);
  assert.equal(box.packages(), lockfile(1));
  assert.equal(box.calls("corepack").length, 0);
  assert.ok(box.calls("systemctl").length > 0, "positive control: the recorders are the ones on PATH");
}));

test("the install fails: the old commit and its packages are kept, the state names the reason, exit 1; the same commit waits 10 minutes, a new one does not", () => inSandbox((box) => {
  const old = box.head();
  const bad = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  box.installs({ fails: true });
  const run = box.follow();
  assert.equal(run.status, 1);
  assert.match(run.stderr, /install failed: .*ERR_PNPM_NO_MATCH/);
  assert.equal(box.head(), old);
  assert.equal(box.packages(), lockfile(1));
  assert.equal(box.leftovers(), false);
  const state = box.state();
  assert.deepEqual([state.head, state.target, state.failure?.step], [old, bad, "install"]);
  assert.match(state.failure!.reason, /ERR_PNPM_NO_MATCH/);
  assert.ok(state.behindSince);

  const second = box.follow();
  assert.equal(second.status, 1, "not tried again is not the same as current");
  assert.match(second.stderr, /not tried again yet after install failed/);
  assert.equal(box.calls("corepack").length, 1, "nothing was installed within 10 minutes");
  assert.deepEqual(box.state().failure, state.failure);

  box.writeState({ ...state, failure: { ...state.failure!, since: ago(60 * MINUTE), at: ago(11 * MINUTE) } });
  assert.equal(box.follow().status, 1);
  assert.equal(box.calls("corepack").length, 2, "after 10 minutes the same commit is tried again");
  assert.ok(Date.now() - Date.parse(box.state().failure!.since) > 59 * MINUTE, "and `since` still says when it began");

  const good = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(3) });
  box.installs();
  box.forgetFetch();
  assert.equal(box.follow().status, 0, "a new commit is tried at once");
  assert.equal(box.head(), good);
  assert.equal(box.packages(), lockfile(3));
  assert.equal(box.state().failure, null);
}));

test("a commit that reaches main while another one's install fails is tried at once, and not held for it", () => inSandbox((box) => {
  const bad = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  const good = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(3) });
  box.git(box.origin, "update-ref", "refs/heads/main", bad);
  box.installs({ fails: true, then: `git -C ${box.checkout} update-ref refs/remotes/origin/main ${good}; git -C ${box.checkout} fetch --quiet origin ${good}` });
  box.git(box.origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  box.git(box.checkout, "fetch", "--quiet", "origin", good);
  box.forgetFetch();
  assert.equal(box.follow().status, 1);
  assert.deepEqual([box.state().failure?.commit, box.state().target], [bad, good]);
  box.git(box.origin, "update-ref", "refs/heads/main", good);
  box.installs();
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), good);
}));

test("two units start together: one install, and both exit 0 on the new commit", () => inSandbox(async (box) => {
  const next = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  assert.deepEqual(await Promise.all([box.followInBackground(), box.followInBackground()]), [0, 0]);
  assert.equal(box.calls("corepack").length, 1);
  assert.equal(box.head(), next);
  assert.equal(box.packages(), lockfile(2));
}));

test("a unit that cannot get the lock leaves the tree alone and exits 1", () => inSandbox((box) => {
  const old = box.head();
  box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  const held = takeCheckoutLock(join(box.checkout, ".git"));
  try {
    assert.equal(withEnvOf(box, () => follow({ copy: "control", checkout: box.checkout, statePath: box.statePath("control"), lockWaitSeconds: 0 })), 1);
  } finally { held!.release(); }
  assert.equal(box.head(), old);
  assert.equal(existsSync(box.statePath("control")), false, "the state file is the lock holder's to write");
}));

test("a tree that something else moved without installing is repaired, though its commit does not change", () => inSandbox((box) => {
  const next = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  box.git(box.checkout, "pull", "--quiet", "--ff-only");
  assert.equal(box.packages(), lockfile(1), "the incident: new code, old packages");
  assert.equal(box.follow().status, 0);
  assert.equal(box.packages(), lockfile(2));
  assert.equal(box.head(), next);
}));

test("a checkout with no packages, or with packages that carry no mark, gets them", () => inSandbox((box) => {
  rmSync(join(box.checkout, "node_modules/.a11y-lockfile"));
  assert.equal(box.follow().status, 0);
  assert.equal(box.calls("corepack").length, 1);
  rmSync(join(box.checkout, "node_modules"), { recursive: true });
  assert.equal(box.follow().status, 0);
  assert.equal(box.packages(), lockfile(1));
}));

test("a play is running: the tree is left alone and that is not a failure; systemd cannot be asked: left alone, and it is one", () => inSandbox((box) => {
  const old = box.head();
  box.commit(box.origin, { "other.txt": "x" });
  box.plays({ running: "a11y-fleet-deploy.service loaded active running x" });
  const waiting = box.follow();
  assert.equal(waiting.status, 0);
  assert.match(waiting.stdout, /a play is running \(a11y-fleet-deploy\.service\)/);
  assert.equal(box.head(), old);
  assert.equal(box.state().failure, null);
  assert.equal(box.state().waiting, "play-running");
  assert.ok(box.state().behindSince, "it asks main under a play, so how far behind it is stays true");
  box.git(box.checkout, "remote", "set-url", "origin", join(box.root, "nowhere"));
  box.forgetFetch();
  assert.equal(box.follow().status, 0, "a fetch that fails under a play is no failure: the copy waits either way");
  assert.deepEqual([box.state().waiting, box.state().failure, box.state().mainUnseen], ["play-running", null, true]);
  assert.equal(box.follow().status, 0);
  assert.equal(box.state().mainUnseen, true, "a fetch that just failed is not read as a recent look at main");
  box.plays({ running: "" });
  assert.equal(box.follow().status, 1, "nor after the play: it is fetched again, and now it says so");
  assert.equal(box.state().failure?.step, "fetch");
  box.plays({ running: "a11y-fleet-deploy.service loaded active running x" });
  box.git(box.checkout, "remote", "set-url", "origin", box.origin);
  assert.equal(box.follow().status, 0);
  assert.equal(box.state().mainUnseen, false, "seen again");
  box.plays({ unreadable: true });
  assert.equal(box.follow().status, 1);
  assert.equal(box.head(), old);
  assert.equal(box.state().failure?.step, "plays");
  assert.equal(box.state().waiting, null);
  const asked = box.calls("systemctl")[0]!;
  assert.match(asked, /--state=running,activating,deactivating,reloading /, "a finished play is `active (exited)`, which is not in flight");
  assert.deepEqual(asked.split(" ").filter((word) => word.endsWith(".service")), [...LAUNCHABLE_PLAYBOOK_NAMES.map((name) => `a11y-fleet-${name}.service`), "a11y-fleet-deploy-*.service"],
    "by the unit names the launcher gives them: systemd says nothing about a name it does not know");
}));

test("a play that starts while the packages install stops the move", () => inSandbox((box) => {
  const old = box.head();
  box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  const systemctl = join(box.root, "bin/systemctl");
  box.installs({ then: `printf '#!/bin/sh\\necho a11y-fleet-patch.service loaded active running x\\n' > ${systemctl}` });
  const run = box.follow();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /a11y-fleet-patch\.service/);
  assert.equal(box.calls("corepack").length, 1, "positive control: the install had run");
  assert.equal(box.head(), old);
  assert.equal(box.packages(), lockfile(1));
}));

test("a fetch that fails leaves the tree alone, exits 1, and is tried again at the next run", () => inSandbox((box) => {
  const old = box.head();
  box.git(box.checkout, "remote", "set-url", "origin", join(box.root, "nowhere"));
  assert.equal(box.follow().status, 1);
  assert.equal(box.head(), old);
  assert.equal(box.state().failure?.step, "fetch");
  assert.equal(box.follow().status, 1, "a fetch that just failed is not read as a recent fetch");
  const next = box.commit(box.origin, { "other.txt": "x" });
  box.git(box.checkout, "remote", "set-url", "origin", box.origin);
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), next);
}));

test("a fetch within the minute is not repeated", () => inSandbox((box) => {
  const old = box.head();
  const next = box.commit(box.origin, { "other.txt": "x" });
  const stamp = join(box.checkout, ".git/FETCH_HEAD");
  writeFileSync(stamp, "");
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), old);
  const twoMinutesAgo = new Date(Date.now() - 2 * MINUTE);
  utimesSync(stamp, twoMinutesAgo, twoMinutesAgo);
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), next);
}));

test("a checkout that cannot fast-forward is refused and never forced; one that is ahead of main is left as it is", () => inSandbox((box) => {
  const ahead = box.commit(box.checkout, { "local.txt": "x" });
  assert.equal(box.follow().status, 0, "it holds everything on main");
  assert.equal(box.head(), ahead);
  const behindSince = new Date("2026-12-20T10:00:00Z");
  box.commit(box.origin, { "one.txt": "x" }, behindSince);
  box.commit(box.origin, { "two.txt": "x" });
  box.forgetFetch();
  assert.equal(box.follow().status, 1);
  assert.equal(box.head(), ahead);
  assert.equal(box.state().failure?.step, "fast-forward");
  assert.equal(box.state().behindSince, behindSince.toISOString(), "since the oldest commit it lacks");
}));

test("git refuses the move (a local change is in its way): the packages stay the old ones too", () => inSandbox((box) => {
  const old = box.head();
  box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  writeFileSync(join(box.checkout, "pnpm-lock.yaml"), "edited by hand\n");
  assert.equal(box.follow().status, 1);
  assert.equal(box.head(), old);
  assert.equal(box.packages(), lockfile(1));
  assert.equal(box.state().failure?.step, "move");
  assert.equal(readFileSync(join(box.checkout, "pnpm-lock.yaml"), "utf8"), "edited by hand\n");
}));

test("the swap fails: the old packages are put back and the tree goes back to the old commit", () => inSandbox((box) => {
  const old = box.head();
  box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  let renames = 0;
  const rename: typeof renameSync = (from, to) => {
    renames += 1;
    if (renames === 2) throw new Error("EIO: no rename today");
    renameSync(from, to);
  };
  assert.equal(withEnvOf(box, () => follow({ copy: "control", checkout: box.checkout, statePath: box.statePath("control"), rename })), 1);
  assert.equal(renames, 3, "aside, in (refused), and back");
  assert.equal(box.head(), old);
  assert.equal(box.packages(), lockfile(1));
  assert.deepEqual([box.state().failure?.step, box.state().failure?.reason], ["swap", "EIO: no rename today"]);
}));

test("the plays it waits for are the ones the launcher can start", () => {
  assert.deepEqual(PLAYS_THAT_HOLD_THE_CHECKOUT, LAUNCHABLE_PLAYBOOK_NAMES);
});

test("follow.ts reaches only Node's built-ins and this folder, so it runs when the installed packages are broken", () => {
  const seen = new Set<string>();
  const outside: string[] = [];
  const walk = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const [, spec] of readFileSync(new URL(name, import.meta.url), "utf8").matchAll(/^import [^;]*?from "([^"]+)";/gm)) {
      if (spec!.startsWith("node:")) continue;
      if (/^\.\/[\w-]+\.ts$/.test(spec!)) walk(spec!); else outside.push(`${name}: ${spec}`);
    }
  };
  walk("./follow.ts");
  assert.ok(seen.has("./packages.ts") && seen.has("./lock.ts") && seen.size >= 8, `the walk followed ${[...seen].join(", ")}`);
  assert.deepEqual(outside, []);
});
