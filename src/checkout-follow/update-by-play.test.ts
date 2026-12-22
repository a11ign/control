/** The job service's copy and the agents' CLI follow `main` by their own plays, and never while a job is queued or running (A11-839). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { JobStore } from "../fleet-jobs/store.ts";
import { cliCopy, jobsFromCli } from "./cli-copy.ts";
import { jobsCopy, jobsInStore } from "./jobs-copy.ts";
import { inSandbox, lockfile, withEnvOf } from "./sandbox.fixture.ts";
import type { Sandbox } from "./sandbox.fixture.ts";
import { updateByPlay } from "./update-by-play.ts";
import type { JobsReading } from "./update-by-play.ts";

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

/** A stand-in for the CLI: `fleet job list --state <s> --json` answers `answers[s]`, and an answer that is not given is a refusal. */
function cliAnswering(box: Sandbox, answers: Record<string, string>): string {
  const cli = join(box.root, "cli.ts");
  writeFileSync(cli, `const answers = ${JSON.stringify(answers)};\nconst answer = answers[process.argv[process.argv.indexOf("--state") + 1]];\n`
    + `if (process.argv.slice(2, 4).join(" ") !== "job list" || !process.argv.includes("--json") || answer === undefined) { console.error("could not reach the control plane"); process.exit(2); }\nconsole.log(answer);\n`);
  chmodSync(cli, 0o755);
  return cli;
}

/** Each copy, with a way to have its jobs in each of the ticket's states read by the copy's own reader. */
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
  {
    name: "cli-copy", make: cliCopy, state: "fleet-cli", installs: 0, args: /^ansible-playbook ansible\/fleet-cli-agents-install\.yml /,
    reads: {
      queued: (box: Sandbox) => jobsFromCli(cliAnswering(box, { queued: JSON.stringify([{ id: NEXT_ID }]), running: "[]" })),
      running: (box: Sandbox) => jobsFromCli(cliAnswering(box, { queued: "[]", running: JSON.stringify([{ id: ID }]) })),
      unreadable: (box: Sandbox) => jobsFromCli(cliAnswering(box, { queued: "[]" })),
      none: (box: Sandbox) => jobsFromCli(cliAnswering(box, { queued: "[]", running: "[]" })),
    },
  },
];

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

  test(`${copy.name}: a play that fails after it moved the tree is recorded, and is run again from the commit it started from until it succeeds`, () => inSandbox((box) => {
    const old = box.head();
    const next = box.commit(box.origin, { "other.txt": "x" });
    box.playbook({ fails: true });
    const none = () => copy.reads.none(box);
    assert.equal(update(box, none), 1);
    assert.equal(box.head(), next, "the tree is on main");
    assert.equal(box.state(copy.state).failure?.step, "play");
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
    const program = `const { updateByPlay } = await import(${JSON.stringify(new URL("./update-by-play.ts", import.meta.url).href)});
      const { ${copy.make.name} } = await import(${JSON.stringify(new URL(`./${copy.name}.ts`, import.meta.url).href)});
      updateByPlay(${copy.make.name}({ checkout: ${JSON.stringify(box.checkout)}, statePath: ${JSON.stringify(box.statePath(copy.state))}, readJobs: () => ({ active: [] }) }));`;
    assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", program], { env: box.env, cwd: box.root }).signal, "SIGKILL");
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
  assert.equal(withEnvOf(box, () => updateByPlay(cliCopy({ checkout: box.checkout, statePath: box.statePath("fleet-cli"), readJobs: () => ({ active: [] }) }))), 1);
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
  assert.match(read("ansible/files/a11ign-fleet-cli-follow.service"), /^ExecStart=%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/checkout-follow\/cli-copy\.ts$/m);
  for (const [play, unit] of [["fleet-jobs-follow-schedule", "a11y-fleet-jobs-follow"], ["fleet-cli-follow-schedule", "a11ign-fleet-cli-follow"]]) {
    assert.match(read(`ansible/${play}.yml`), new RegExp(`- ${unit}\\.timer\\n\\s+- ${unit}\\.service`));
    assert.match(read(`ansible/files/${unit}.timer`), new RegExp(`^OnCalendar=\\*-\\*-\\* \\*:\\d\\d/15:00$[\\s\\S]*^Unit=${unit}\\.service$`, "m"));
  }
});
