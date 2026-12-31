// no-token: gh -- `runBehindTheGates` runs with `ssh`, the claim and `exit` injected.
/**
 * A11-1154: what the dispatcher does with a run held to the control machine's commit.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { controlMachine, type ControlMachine } from "../fleet-deploy-runs/control.fixture.ts";
import { sandboxGitEnv } from "../git-safe-env.ts";
import { installedLayersRead, manifestOf } from "../layer-checkouts.ts";
import { readDeployPins } from "../layer-pins.ts";
import { isTrialRun, preflightBehindGates, stayOnPlaneCommit, type GatedRun } from "../fleet-playbook.ts";
import { playEnv, runThroughWrapper } from "../fleet-upgrade.ts";

test("A11-1154: a trial put on or taken off asks which commit: own-nvda.yml, and deploy.yml of named boxes or of a trial", () => {
  assert.ok(isTrialRun(["--playbook=own-nvda.yml"]));
  assert.ok(isTrialRun(["--playbook=deploy.yml", "--limit=a11y-worker-6"]));
  assert.ok(isTrialRun(["--trial=nvda-worker@1.0.0"]));
  assert.ok(!isTrialRun(["--playbook=deploy.yml"]));
  assert.ok(!isTrialRun(["--playbook=provision-role.yml", "--limit=a11y-worker-6"]));
});

test("A11-1154: fleet:patch's plays stay on this tree, its deploy of named boxes included", async () => {
  const step = ["--playbook=deploy.yml", "--limit=a11y-worker-6"];
  assert.equal(isTrialRun(step, playEnv({})), false);
  assert.equal(isTrialRun(step, {}), true);
  const folder = mkdtempSync(join(tmpdir(), "upgrade-play-"));
  try {
    writeFileSync(join(folder, "play.cjs"), "process.stdout.write(`own tree ${process.env.A11Y_OWN_TREE}\\n`);");
    const played = await runThroughWrapper({ playbook: "deploy.yml", args: [] }, join(folder, "play.cjs"));
    assert.deepEqual(played, { status: 0, output: "own tree 1\n" });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

/** The control machine's checkout as a repository, with a commit that changes a playbook. */
function repository(machine: ControlMachine) {
  const checkout = join(machine.root, "checkout");
  const git = (...args: string[]) => execFileSync("git", ["-C", checkout, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8", env: sandboxGitEnv() }).trim();
  const commit = (text: string): string => {
    mkdirSync(join(checkout, "ansible"), { recursive: true });
    writeFileSync(join(checkout, "ansible/deploy.yml"), text);
    git("add", "ansible");
    git("commit", "--quiet", "-m", text);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet", ".");
  return { commit };
}

async function onMachine(body: (machine: ControlMachine, git: ReturnType<typeof repository>) => Promise<void>): Promise<void> {
  const machine = controlMachine();
  try { await body(machine, repository(machine)); } finally { machine.dispose(); }
}

const TRIAL_RUN = { boxes: "a11y-worker-6", owner: "A11-1138" };

test("A11-1154: a move between the step and the start starts no unit, and gives back the records, the claim and the lease", () => onMachine(async (machine, git) => {
  const held = git.commit("one");
  git.commit("two");
  const ran = await machine.run({ holder: "a", ...TRIAL_RUN, over: { planeAt: held } });
  assert.equal(ran.status, 72, ran.out);
  assert.deepEqual([Object.keys(machine.units()), machine.records(), machine.held()], [[], [], {}], ran.out);
  assert.ok(machine.claims().every((claim) => claim.endedAt !== undefined), JSON.stringify(machine.claims()));
  assert.match(ran.out, /deploy\.yml was not started: the control machine moved off/);
}));

test("A11-1154: on the run's commit the unit is started", () => onMachine(async (machine, git) => {
  const held = git.commit("one");
  const ran = await machine.run({ holder: "a", ...TRIAL_RUN, over: { planeAt: held } });
  assert.equal(ran.status, 0, ran.out);
  assert.equal(Object.keys(machine.units()).length, 1);
}));

const STAY = { chosen: "deploy.yml", planeAt: "1".repeat(40), layerCommits: {} };
class Exited extends Error { status: number; constructor(status: number) { super("exit"); this.status = status; } }

const MANIFEST = manifestOf(readDeployPins());
/** The reading of a control machine whose installed layers are the declared ones. */
const IN_STEP = Object.entries(MANIFEST.layers).map(([name, layer]) => `${name} ${layer.version} ${layer.version}`).join("\n");

/** `lagging` makes the installed layers read as none; the step answers `answer`. Every command sent is kept. */
function plane(answer: object, { lagging = false } = {}) {
  const sent: string[] = [];
  const refused: string[] = [];
  const ssh = (command: string) => {
    sent.push(command);
    if (command === installedLayersRead(MANIFEST)) return lagging ? "" : IN_STEP;
    return command.includes("checkout-step.lock") ? JSON.stringify(answer) : "";
  };
  const deps = { ssh, declaredCore: () => "1".repeat(40), say: () => {}, refuse: (why: string): never => { refused.push(why); throw new Exited(1); } };
  const exit = (status: number): never => { throw new Exited(status); };
  const modes = () => sent.filter((command) => command.includes("checkout-step.lock"))
    .map((command) => (JSON.parse(Buffer.from(command.split(" ").at(-1)!, "base64").toString()) as { mode: string }).mode);
  return { refused, modes, run: () => stayOnPlaneCommit(STAY, { deps, exit, buildPin: async () => {} }) };
}

const statusOf = async (run: Promise<unknown>): Promise<number> => run.then(() => 0, (error: unknown) => (error as Exited).status);

test("A11-1154: a checkout that moved on in a file a play reads ends the run with 72, having moved nothing", async () => {
  // Layers that differ because the checkout moved on are not a lag to refuse: the run is started again.
  for (const lagging of [false, true]) {
    const moved = plane({ action: "moved-on", head: "2".repeat(40), files: ["deploy-pins.json"] }, { lagging });
    assert.equal(await statusOf(moved.run()), 72, moved.refused.join());
    assert.deepEqual([moved.refused, moved.modes()], [[], ["stay"]]);
  }
});

test("A11-1154: on its commit the run goes on without moving anything, and layers that lag there are still refused", async () => {
  const same = plane({ action: "same", head: STAY.planeAt });
  assert.equal(await statusOf(same.run()), 0, same.refused.join());
  assert.deepEqual(same.modes(), ["stay"]);
  const lagging = plane({ action: "same", head: STAY.planeAt }, { lagging: true });
  assert.equal(await statusOf(lagging.run()), 1);
  assert.match(lagging.refused.join(), /the read of .* returned no line for it/);
});

test("A11-1154: a preflight of a held run does not ask whether this tree's ref is on origin", async () => {
  const asked: string[] = [];
  const run = { chosen: "deploy.yml", ref: "HEAD", limitFlag: "a11y-worker-6", planeAt: "1".repeat(40) } as GatedRun;
  const deps = { checkRef: (ref: string) => asked.push(ref), buildPin: async () => {}, ssh: () => "", readFleet: () => { throw new Error("stop here"); }, exit: (status: number): never => { throw new Exited(status); } };
  await preflightBehindGates(run, deps as never).catch(() => {});
  assert.deepEqual(asked, []);
  await preflightBehindGates({ ...run, planeAt: undefined }, deps as never).catch(() => {});
  assert.deepEqual(asked, ["HEAD"]);
});
