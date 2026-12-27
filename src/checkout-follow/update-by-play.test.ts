/**
 * The job service's copy and the agents' CLI follow `main` by their own plays (A11-839). The job service's checkout moves in place, so never while a job is queued or running;
 * the CLI builds each version in a folder of its own, so it waits for nothing (A11-1068).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { JobStore } from "../fleet-jobs/store.ts";
import { cliCopy, followCli } from "./cli-copy.ts";
import { jobsCopy, jobsInStore } from "./jobs-copy.ts";
import { inSandbox, lockfile, withEnvOf } from "./sandbox.fixture.ts";
import type { Sandbox } from "./sandbox.fixture.ts";
import { updateByPlay } from "./update-by-play.ts";
import type { JobsReading, PlayedCopy } from "./update-by-play.ts";

const ID = "fj-20261222T130755Z-01fa9a";
const NEXT_ID = "fj-20261222T130756Z-20bb62";

/** A job store in the sandbox holding these jobs; null is a job with a request and no state yet. */
function storeWith(box: Sandbox, jobs: Record<string, string | null>): JobStore {
  const store = new JobStore(join(box.root, "store"));
  mkdirSync(store.dir, { recursive: true });
  for (const [id, state] of Object.entries(jobs)) {
    mkdirSync(store.jobDir(id), { recursive: true });
    writeFileSync(join(store.jobDir(id), "request.json"), JSON.stringify({ version: 1, id }));
    if (state !== null) writeFileSync(join(store.jobDir(id), "state.json"), state);
  }
  return store;
}
const inState = (state: string): string => JSON.stringify({ version: 1, state });

/** The job service's copy, with a way to have its jobs in each state read by its own reader. */
const COPIES = [
  {
    name: "jobs-copy", make: jobsCopy, state: "fleet-jobs", installs: 1, args: /^ansible-playbook -i \S+\/this-control-machine\.ini ansible\/fleet-jobs-install\.yml /,
    reads: {
      queued: (box: Sandbox) => jobsInStore(storeWith(box, { [ID]: inState("done"), [NEXT_ID]: null })),
      running: (box: Sandbox) => jobsInStore(storeWith(box, { [ID]: inState("running"), [NEXT_ID]: inState("done") })),
      unreadable: (box: Sandbox) => jobsInStore(storeWith(box, { [ID]: "{ not json" })),
      none: (box: Sandbox) => jobsInStore(storeWith(box, { [ID]: inState("done"), [NEXT_ID]: inState("failed") })),
    },
  },
];

/** Update a copy as its unit does, in a process of its own, with these jobs read as queued or running. */
function updateInOwnProcess(box: Sandbox, copy: (typeof COPIES)[number], active: string[]) {
  const program = `const { updateByPlay } = await import(${JSON.stringify(new URL("./update-by-play.ts", import.meta.url).href)});
    const { ${copy.make.name} } = await import(${JSON.stringify(new URL(`./${copy.name}.ts`, import.meta.url).href)});
    updateByPlay(${copy.make.name}({ checkout: ${JSON.stringify(box.checkout)}, statePath: ${JSON.stringify(box.statePath(copy.state))}, readJobs: () => (${JSON.stringify({ active })}) }));`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", program], { env: box.env, cwd: box.root, encoding: "utf8" });
}

for (const copy of COPIES) {
  const update = (box: Sandbox, readJobs: () => JobsReading): number =>
    withEnvOf(box, () => updateByPlay(copy.make({ checkout: box.checkout, statePath: box.statePath(copy.state), readJobs })));

  test(`${copy.name}: behind main, it runs no play while a job is queued, running or unreadable, and runs it once when there is none`, () => inSandbox((box) => {
    const old = box.head();
    const next = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2), "ansible/play.yml": "new\n" });
    assert.equal(update(box, () => copy.reads.queued(box)), 0, "waiting is not a failure");
    assert.equal(update(box, () => copy.reads.running(box)), 0);
    assert.deepEqual(box.calls("ansible-playbook"), []);
    assert.deepEqual([box.head(), box.state(copy.state).failure, box.state(copy.state).target], [old, null, next]);
    assert.ok(box.state(copy.state).behindSince);

    assert.equal(update(box, () => copy.reads.unreadable(box)), 1);
    assert.deepEqual(box.calls("ansible-playbook"), []);
    assert.equal(box.head(), old);
    assert.equal(box.state(copy.state).failure?.step, "jobs");

    assert.equal(update(box, () => copy.reads.none(box)), 0);
    assert.equal(box.calls("ansible-playbook").length, 1);
    assert.match(box.calls("ansible-playbook")[0]!, copy.args);
    assert.match(box.calls("ansible-playbook")[0]!, /\(laid: new\) from /, "the play is the one of the commit it moves to");
    assert.equal(box.calls("corepack").length, copy.installs, "only the copy whose play cannot undo an install proves it first");
    assert.deepEqual([box.head(), box.state(copy.state).failure, box.state(copy.state).behindSince], [next, null, null]);
    assert.equal(box.leftovers(), false);

    assert.equal(update(box, () => { throw new Error("a current copy asks about no job"); }), 0);
    assert.equal(box.calls("ansible-playbook").length, 1);
  }));

  // Its line is read from a process of its own: CI's runner gives a test no way to stand in for `process.stdout`.
  test(`${copy.name}: while it waits for a job, it says which one`, () => inSandbox((box) => {
    box.commit(box.origin, { "other.txt": "x" });
    const run = updateInOwnProcess(box, copy, [NEXT_ID]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`a job is queued or running \\(${NEXT_ID}\\), checkout left alone`));
  }));

  test(`${copy.name}: a play that fails after it moved the tree is recorded, and is run again from the commit it started from until it succeeds`, () => inSandbox((box) => {
    const old = box.head();
    const next = box.commit(box.origin, { "other.txt": "x" });
    box.playbook({ fails: true });
    const none = () => copy.reads.none(box);
    assert.equal(update(box, none), 1);
    assert.equal(box.head(), next, "the tree is on main");
    assert.equal(box.state(copy.state).failure?.step, "play");
    assert.equal(box.state(copy.state).failure?.commit, null, "the commit is recorded for a copy behind a link only");
    assert.match(box.state(copy.state).failure!.reason, /fatal: \[x\]: FAILED! => msg: the heartbeat is old/);
    assert.equal(update(box, () => copy.reads.unreadable(box)), 1);
    assert.equal(box.state(copy.state).unfinishedPlayFrom, old, "a failed read does not make the unfinished play forgotten");
    box.playbook();
    assert.equal(update(box, none), 0);
    const plays = box.calls("ansible-playbook");
    assert.equal(plays.length, 2);
    assert.ok(plays[1]!.endsWith(`from ${old}`), "the play sees the tree move again, which is what makes it restart the service");
    assert.deepEqual([box.head(), box.state(copy.state).failure, box.state(copy.state).unfinishedPlayFrom], [next, null, null]);
  }));

  test(`${copy.name}: an updater killed in the middle of its play, with the tree moved, runs the play again and does not read as current`, () => inSandbox((box) => {
    const old = box.head();
    const next = box.commit(box.origin, { "other.txt": "x" });
    box.playbook({ killsItsCaller: true });
    assert.equal(updateInOwnProcess(box, copy, []).signal, "SIGKILL");
    assert.equal(box.head(), next, "the tree had moved");
    box.playbook();
    assert.equal(update(box, () => copy.reads.none(box)), 0);
    assert.equal(box.calls("ansible-playbook").length, 2);
    assert.ok(box.calls("ansible-playbook")[1]!.endsWith(`from ${old}`));
  }));

  test(`${copy.name}: a branch installed over main after a failed play is left there`, () => inSandbox((box) => {
    box.commit(box.origin, { "other.txt": "x" });
    box.playbook({ fails: true });
    assert.equal(update(box, () => copy.reads.none(box)), 1);
    const branch = box.commit(box.checkout, { "fix.txt": "x" });
    assert.equal(update(box, () => copy.reads.none(box)), 0);
    assert.equal(box.head(), branch);
    assert.equal(box.calls("ansible-playbook").length, 1);
  }));
}

const cliIn = (box: Sandbox, over: Partial<PlayedCopy> = {}): PlayedCopy => cliCopy({ checkout: box.checkout, statePath: box.statePath("fleet-cli"), ...over });
const updateCli = (box: Sandbox): number => withEnvOf(box, () => updateByPlay(cliIn(box)));
/** The recorded failure, moved back in time. */
function ageFailure(box: Sandbox, minutes: number): void {
  const state = box.state("fleet-cli");
  box.writeState({ ...state, failure: { ...state.failure!, at: new Date(Date.now() - minutes * 60_000).toISOString() } });
}
/** A play that fails and leaves the checkout where it was, as a play does that never switched the link. */
const failingBeforeTheSwitch = (box: Sandbox): void => box.playbook({ fails: true, moves: false });

test("cli-copy: it names the command's link, and asks about no job", () => inSandbox((box) => {
  const copy = withEnvOf(box, () => cliCopy());
  assert.equal(copy.checkout, `${box.env.HOME}/.atomaut/fleet-cli`);
  assert.equal(copy.readJobs, undefined);
}));

test("cli-copy: behind main it runs its play at once, proving no install first", () => inSandbox((box) => {
  const next = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  assert.equal(updateCli(box), 0);
  assert.equal(box.calls("ansible-playbook").length, 1);
  assert.match(box.calls("ansible-playbook")[0]!, /^ansible-playbook ansible\/fleet-cli-agents-install\.yml /);
  assert.deepEqual([box.calls("corepack"), box.head(), box.state("fleet-cli").failure], [[], next, null]);
  assert.equal(updateCli(box), 0);
  assert.equal(box.calls("ansible-playbook").length, 1, "a current copy runs nothing");
}));

test("cli-copy: a commit whose play failed is held for 60 minutes, and then tried again", () => inSandbox((box) => {
  const next = box.commit(box.origin, { "other.txt": "x" });
  failingBeforeTheSwitch(box);
  assert.equal(updateCli(box), 1);
  assert.deepEqual([box.state("fleet-cli").failure?.step, box.state("fleet-cli").failure?.commit], ["play", next]);
  box.playbook();
  ageFailure(box, 59);
  assert.equal(updateCli(box), 1);
  assert.equal(box.calls("ansible-playbook").length, 1, "too soon");
  assert.equal(box.state("fleet-cli").failure?.step, "play", "the failure stands while it is held");
  ageFailure(box, 60.01);
  assert.equal(updateCli(box), 0);
  assert.equal(box.calls("ansible-playbook").length, 2);
}));

test("cli-copy: a new commit on main is tried at once, whatever failed before it", () => inSandbox((box) => {
  box.commit(box.origin, { "other.txt": "x" });
  failingBeforeTheSwitch(box);
  assert.equal(updateCli(box), 1);
  const newer = box.commit(box.origin, { "other.txt": "y" });
  box.playbook();
  assert.equal(updateCli(box), 0);
  assert.deepEqual([box.calls("ansible-playbook").length, box.head()], [2, newer]);
}));

test("cli-copy: a fetch that failed is tried again at the next firing", () => inSandbox((box) => {
  box.git(box.checkout, "remote", "set-url", "origin", `${box.root}/nowhere`);
  assert.equal(updateCli(box), 1);
  assert.equal(box.state("fleet-cli").failure?.step, "fetch");
  box.git(box.checkout, "remote", "set-url", "origin", box.origin);
  box.commit(box.origin, { "other.txt": "x" });
  assert.equal(updateCli(box), 0);
  assert.equal(box.calls("ansible-playbook").length, 1);
}));

test("cli-copy: a play cut short after the switch is run again at the next firing, with the version's own folder left on its commit", () => inSandbox((box) => {
  const next = box.commit(box.origin, { "other.txt": "x" });
  box.playbook({ fails: true });
  assert.equal(updateCli(box), 1);
  assert.equal(box.head(), next, "the link is on the target");
  box.playbook();
  assert.equal(updateCli(box), 0);
  const plays = box.calls("ansible-playbook");
  assert.equal(plays.length, 2);
  assert.ok(plays[1]!.endsWith(`from ${next}`), "no version folder is taken back to the old commit");
  assert.equal(box.state("fleet-cli").unfinishedPlayFrom, null);
}));

test("cli-copy: a version folder's lock and staging folder are the repository's own, not the folder's", () => inSandbox((box) => {
  const version = `${box.root}/version`;
  box.git(box.checkout, "worktree", "add", "--detach", "--quiet", version);
  box.commit(box.origin, { "other.txt": "x" });
  const staged = `${box.root}/staged`;
  box.program("ansible-playbook", `pwd > ${staged}\ngit -C ${version} merge --quiet --ff-only origin/main`);
  assert.equal(withEnvOf(box, () => updateByPlay(cliIn(box, { checkout: version }))), 0);
  assert.equal(readFileSync(staged, "utf8").trim(), `${box.checkout}/.git/a11y-follow-staging`);
  assert.ok(existsSync(`${box.checkout}/.git/a11y-follow.lock`));
}));

test("cli-copy: each firing marks the versions the link does not name, when the update failed too", () => inSandbox((box) => {
  const versions = `${box.checkout}-versions/versions`;
  mkdirSync(`${versions}/abc`, { recursive: true });
  box.commit(box.origin, { "other.txt": "x" });
  failingBeforeTheSwitch(box);
  assert.equal(withEnvOf(box, () => followCli(cliIn(box))), 1);
  assert.ok(existsSync(`${versions}/abc.left`));
}));

test("jobs-copy: a job that is submitted while the lockfile is being proven stops the play", () => inSandbox((box) => {
  box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  const readJobs = (): JobsReading => ({ active: box.calls("corepack").length ? [ID] : [] });
  assert.equal(withEnvOf(box, () => updateByPlay(jobsCopy({ checkout: box.checkout, statePath: box.statePath("fleet-jobs"), readJobs }))), 0);
  assert.equal(box.calls("corepack").length, 1);
  assert.deepEqual(box.calls("ansible-playbook"), []);
}));

test("jobs-copy: a lockfile that does not install never reaches the play, so the service keeps its code", () => inSandbox((box) => {
  const old = box.head();
  box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  box.installs({ fails: true });
  assert.equal(withEnvOf(box, () => updateByPlay(jobsCopy({ checkout: box.checkout, statePath: box.statePath("fleet-jobs"), readJobs: () => ({ active: [] }) }))), 1);
  assert.deepEqual(box.calls("ansible-playbook"), []);
  assert.equal(box.head(), old);
  assert.equal(box.state("fleet-jobs").failure?.step, "install");
}));

test("a play that says it succeeded and left the checkout behind is a failure", () => inSandbox((box) => {
  box.commit(box.origin, { "other.txt": "x" });
  box.playbook({ moves: false });
  assert.equal(withEnvOf(box, () => updateByPlay(cliIn(box))), 1);
  assert.match(box.state("fleet-cli").failure!.reason, /still not on/);
}));

test("a branch put on the job service's checkout to prove it is left there", () => inSandbox((box) => {
  const branch = box.commit(box.checkout, { "branch.txt": "x" });
  box.commit(box.origin, { "other.txt": "x" });
  assert.equal(withEnvOf(box, () => updateByPlay(jobsCopy({ checkout: box.checkout, statePath: box.statePath("fleet-jobs"), readJobs: () => ({ active: [] }) }))), 1);
  assert.equal(box.head(), branch);
  assert.deepEqual(box.calls("ansible-playbook"), []);
  assert.equal(box.state("fleet-jobs").failure?.step, "fast-forward");
}));

test("a store that is not there is unreadable, and not a store with no jobs", () => {
  assert.ok("unreadable" in jobsInStore(new JobStore("/nowhere/a11y-fleet-jobs")));
});

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("each unit runs its program, and its play installs that pair and names the state folder the program writes", () => {
  const jobsUnit = read("ansible/files/a11y-fleet-jobs-follow.service");
  assert.match(jobsUnit, /^ExecStart=.* \/root\/control\/src\/checkout-follow\/jobs-copy\.ts$/m);
  assert.match(jobsUnit, /^StateDirectory=a11y-checkout-follow$/m);
  assert.match(jobsUnit, /^Environment=A11Y_PVE_KEY=\/root\/\.ssh\/\S+$/m, "the play refuses to start without the name");
  assert.match(jobsUnit, /^Environment=PATH=.*:\/root\/\.local\/bin$/m, "where the control machine's ansible-playbook is");
  assert.match(read("ansible/files/a11y-fleet-jobs-follow.timer"), /^OnCalendar=\*-\*-\* \*:\d\d\/15:00$/m);
  assert.match(read("ansible/files/a11ign-fleet-cli-follow.timer"), /^OnCalendar=\*-\*-\* \*:04\/5:00$/m, "every 5 minutes");
  assert.match(read("ansible/files/a11ign-fleet-cli-follow.service"), /^ExecStart=%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/checkout-follow\/cli-copy\.ts$/m);
  for (const [play, unit] of [["fleet-jobs-follow-schedule", "a11y-fleet-jobs-follow"], ["fleet-cli-follow-schedule", "a11ign-fleet-cli-follow"]]) {
    assert.match(read(`ansible/${play}.yml`), new RegExp(`- ${unit}\\.timer\\n\\s+- ${unit}\\.service`));
    assert.match(read(`ansible/files/${unit}.timer`), new RegExp(`^Unit=${unit}\\.service$`, "m"));
  }
});
