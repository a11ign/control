/**
 * The job service's copy and the agents' CLI follow `main` by their own plays (A11-839). Each play builds a version in a folder of its own and switches a link to it, so
 * neither copy waits for anything (A11-1068).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { cliCopy, followCli } from "./cli-copy.ts";
import { followJobs, jobsCopy } from "./jobs-copy.ts";
import { inSandbox, lockfile, withEnvOf } from "./sandbox.fixture.ts";
import type { Sandbox } from "./sandbox.fixture.ts";
import { updateByPlay } from "./update-by-play.ts";
import type { PlayedCopy } from "./update-by-play.ts";

const cliIn = (box: Sandbox, over: Partial<PlayedCopy> = {}): PlayedCopy => cliCopy({ checkout: box.checkout, statePath: box.statePath("fleet-cli"), ...over });
const updateCli = (box: Sandbox): number => withEnvOf(box, () => updateByPlay(cliIn(box)));
/** The recorded failure, moved back in time. */
function ageFailure(box: Sandbox, minutes: number): void {
  const state = box.state("fleet-cli");
  box.writeState({ ...state, failure: { ...state.failure!, at: new Date(Date.now() - minutes * 60_000).toISOString() } });
}
/** A play that fails and leaves the checkout where it was, as a play does that never switched the link. */
const failingBeforeTheSwitch = (box: Sandbox): void => box.playbook({ fails: true, moves: false });

test("cli-copy: it names the command's link", () => inSandbox((box) => {
  assert.equal(withEnvOf(box, () => cliCopy()).checkout, `${box.env.HOME}/.atomaut/fleet-cli`);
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


const jobsIn = (box: Sandbox, over: Partial<PlayedCopy> = {}): PlayedCopy => jobsCopy({ checkout: box.checkout, statePath: box.statePath("fleet-jobs"), ...over });
const updateJobs = (box: Sandbox): number => withEnvOf(box, () => updateByPlay(jobsIn(box)));

test("jobs-copy: it names the service's link, and behind main it runs its play at once, whatever the store holds, proving no install first", () => inSandbox((box) => {
  assert.equal(withEnvOf(box, () => jobsCopy()).checkout, "/root/fleet-jobs");
  const next = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2), "ansible/play.yml": "new\n" });
  assert.equal(updateJobs(box), 0);
  assert.equal(box.calls("ansible-playbook").length, 1);
  assert.match(box.calls("ansible-playbook")[0]!, /^ansible-playbook -i \S+\/this-control-machine\.ini ansible\/fleet-jobs-install\.yml /);
  assert.match(box.calls("ansible-playbook")[0]!, /\(laid: new\) from /, "the play is the one of the commit it moves to");
  assert.deepEqual([box.calls("corepack"), box.head(), box.state("fleet-jobs").failure, box.state("fleet-jobs").behindSince], [[], next, null, null]);
  assert.equal(box.leftovers(), false);
}));

test("jobs-copy: a version that did not come up is held, so the fleet is not drained at every firing", () => inSandbox((box) => {
  const next = box.commit(box.origin, { "other.txt": "x" });
  failingBeforeTheSwitch(box);
  assert.equal(updateJobs(box), 1);
  assert.deepEqual([box.state("fleet-jobs").failure?.step, box.state("fleet-jobs").failure?.commit], ["play", next]);
  assert.match(box.state("fleet-jobs").failure!.reason, /fatal: \[x\]: FAILED! => msg: the heartbeat is old/);
  box.playbook();
  assert.equal(updateJobs(box), 1);
  assert.equal(box.calls("ansible-playbook").length, 1);
}));

test("jobs-copy: an updater killed in the middle of its play, with the link moved, runs the play again and does not read as current", () => inSandbox((box) => {
  const next = box.commit(box.origin, { "other.txt": "x" });
  box.playbook({ killsItsCaller: true });
  const program = `const { updateByPlay } = await import(${JSON.stringify(new URL("./update-by-play.ts", import.meta.url).href)});
    const { jobsCopy } = await import(${JSON.stringify(new URL("./jobs-copy.ts", import.meta.url).href)});
    updateByPlay(jobsCopy({ checkout: ${JSON.stringify(box.checkout)}, statePath: ${JSON.stringify(box.statePath("fleet-jobs"))} }));`;
  assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", program], { env: box.env, cwd: box.root, encoding: "utf8" }).signal, "SIGKILL");
  assert.equal(box.head(), next, "the link had moved");
  box.playbook();
  assert.equal(updateJobs(box), 0);
  assert.equal(box.calls("ansible-playbook").length, 2);
}));

test("jobs-copy: a running service that does not say it drains is moved only when no job is queued or running", () => inSandbox((box) => {
  const next = box.commit(box.origin, { "other.txt": "x" });
  const store = `${box.root}/store`;
  const id = "fj-20261227T100000Z-000001";
  mkdirSync(`${store}/${id}`, { recursive: true });
  writeFileSync(`${store}/${id}/request.json`, "{}");
  const beat = (over: Record<string, unknown> = {}): void => writeFileSync(`${store}/service.json`, JSON.stringify({ heartbeatAt: new Date().toISOString(), ...over }));
  beat();
  assert.equal(updateJobs(box), 0, "waiting is not a failure");
  assert.equal(box.calls("ansible-playbook").length, 0);
  beat({ drains: true });
  assert.equal(updateJobs(box), 0);
  assert.equal(box.head(), next);
}));

test("a branch installed over main after a failed play is left there", () => inSandbox((box) => {
  box.commit(box.origin, { "other.txt": "x" });
  box.playbook({ fails: true });
  assert.equal(updateJobs(box), 1);
  const branch = box.commit(box.checkout, { "fix.txt": "x" });
  assert.equal(updateJobs(box), 0);
  assert.equal(box.head(), branch);
  assert.equal(box.calls("ansible-playbook").length, 1);
}));

test("jobs-copy: each firing marks the versions nothing uses, and not the one the service says it runs", () => inSandbox((box) => {
  const versions = `${box.checkout}-versions/versions`;
  for (const name of ["abc", "def", "before-abc"]) mkdirSync(`${versions}/${name}`, { recursive: true });
  const store = `${box.root}/store`;
  mkdirSync(store);
  writeFileSync(`${store}/service.json`, JSON.stringify({ commit: "abc" }));
  assert.equal(withEnvOf(box, () => followJobs(jobsIn(box), store)), 0);
  assert.deepEqual(["abc", "def", "before-abc"].map((name) => existsSync(`${versions}/${name}.left`)), [false, true, false]);
}));

test("jobs-copy: with no heartbeat to read it still removes old versions, and the update's exit code is the firing's", () => inSandbox((box) => {
  const versions = `${box.checkout}-versions/versions`;
  mkdirSync(`${versions}/abc`, { recursive: true });
  box.commit(box.origin, { "other.txt": "x" });
  failingBeforeTheSwitch(box);
  assert.equal(withEnvOf(box, () => followJobs(jobsIn(box), `${box.root}/no-store`)), 1);
  assert.ok(existsSync(`${versions}/abc.left`));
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
  assert.equal(withEnvOf(box, () => updateByPlay(jobsIn(box))), 1);
  assert.equal(box.head(), branch);
  assert.deepEqual(box.calls("ansible-playbook"), []);
  assert.equal(box.state("fleet-jobs").failure?.step, "fast-forward");
}));

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("each unit runs its program, and its play installs that pair and names the state folder the program writes", () => {
  const jobsUnit = read("ansible/files/a11y-fleet-jobs-follow.service");
  assert.match(jobsUnit, /^ExecStart=.* \/root\/control\/src\/checkout-follow\/jobs-copy\.ts$/m);
  assert.match(jobsUnit, /^StateDirectory=a11y-checkout-follow$/m);
  assert.match(jobsUnit, /^Environment=A11Y_PVE_KEY=\/root\/\.ssh\/\S+$/m, "the play refuses to start without the name");
  assert.match(jobsUnit, /^Environment=PATH=.*:\/root\/\.local\/bin$/m, "where the control machine's ansible-playbook is");
  assert.match(read("ansible/files/a11y-fleet-jobs-follow.timer"), /^OnCalendar=\*-\*-\* \*:01\/5:00$/m, "every 5 minutes");
  assert.match(read("ansible/files/a11ign-fleet-cli-follow.timer"), /^OnCalendar=\*-\*-\* \*:04\/5:00$/m, "every 5 minutes");
  assert.match(read("ansible/files/a11ign-fleet-cli-follow.service"), /^ExecStart=%h\/\.local\/bin\/node %h\/\.atomaut\/fleet-cli\/src\/checkout-follow\/cli-copy\.ts$/m);
  for (const [play, unit] of [["fleet-jobs-follow-schedule", "a11y-fleet-jobs-follow"], ["fleet-cli-follow-schedule", "a11ign-fleet-cli-follow"]]) {
    assert.match(read(`ansible/${play}.yml`), new RegExp(`- ${unit}\\.timer\\n\\s+- ${unit}\\.service`));
    assert.match(read(`ansible/files/${unit}.timer`), new RegExp(`^Unit=${unit}\\.service$`, "m"));
  }
});

test("the state says a move is under way for as long as its play runs, and no longer", () => inSandbox((box) => {
  box.commit(box.origin, { "other.txt": "x" });
  const seen = `${box.root}/seen.json`;
  box.program("ansible-playbook", `cp ${box.statePath("fleet-cli")} ${seen}\ngit -C ${box.checkout} merge --quiet --ff-only origin/main`);
  assert.equal(updateCli(box), 0);
  const during = JSON.parse(readFileSync(seen, "utf8")) as { moving: boolean; behindSince: string | null; mainUnseen: boolean };
  assert.deepEqual([during.moving, Boolean(during.behindSince), during.mainUnseen], [true, true, false]);
  assert.equal(box.state("fleet-cli").moving, false);
}));

test("jobs-copy: a service that may not be stopped yet is waited for, and the state says it is jobs that are waited for", () => inSandbox((box) => {
  box.commit(box.origin, { "other.txt": "x" });
  assert.equal(withEnvOf(box, () => updateByPlay(jobsIn(box, { mustWait: () => "a job is running" }))), 0);
  const { waiting, moving, mainUnseen } = box.state("fleet-jobs");
  assert.deepEqual([waiting, moving, mainUnseen, box.calls("ansible-playbook")], ["jobs-running", false, false, []], "it fetched, so how far behind it is can be told");
  assert.equal(withEnvOf(box, () => updateByPlay(jobsIn(box, { mustWait: () => null }))), 0);
  assert.equal(box.state("fleet-jobs").waiting, null);
}));
