// no-token: gh -- the gates are driven with the control machine, the inventory, /health and the fleet status injected.
/** A11-1134: what each play refuses before a box is changed: a parked target, a box that is off, another ticket's record, a running play, a silent box. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { boxRunFlags, linkGateFor, preflightBehindGates, startPlaybookUnit, unleasedTrialTargets, type GatedRun } from "../fleet-playbook.ts";
import { controlMachine, type ControlMachine } from "../fleet-deploy-runs/control.fixture.ts";
import { ownNvdaExtraVars, ownNvdaRun, type OwnNvdaRun } from "../fleet-deploy-runs/own-nvda.ts";
import { writeTrialsCommand, type TrialRecord } from "../fleet-trials.ts";
import { deployArgs, ownNvdaPlayArgs } from "./play-args.ts";

const ANSIBLE = resolve(import.meta.dirname, "../../ansible");
const PARKED = [2, 3, 4, 5];
const NAME = (n: number) => `a11y-worker-${n}`;
const inventory = ["all:", "  children:", "    a11y_workers:", "      hosts:",
  ...[2, 3, 4, 5, 6, 7, 8].flatMap((n) => [`        ${NAME(n)}:`, `          ansible_host: 192.0.2.${n}`,
    ...(PARKED.includes(n) ? ['          a11y_parked: "2026-12-22: no answer to Wake on LAN"'] : [])])].join("\n") + "\n";

/** The gate of a play, on a fleet where the parked boxes and `off` do not answer. */
const gate = (chosen: string, limitFlag: string | undefined, argv: string[] = [], off: number[] = []) => linkGateFor({
  chosen, limitFlag, argv, ansibleCfgText: readFileSync(resolve(ANSIBLE, "ansible.cfg"), "utf8"),
  groupVarsText: readFileSync(resolve(ANSIBLE, "group_vars/a11y_workers.yml"), "utf8"), readInventories: () => [{ path: "/etc/a11ign/inventory.yml", text: inventory }],
  status: async () => ({ linkLayer: { lines: [], gate: { hold: true, off: [...PARKED, ...off].map(NAME), unknown: [] } } }),
});

const TRIAL = ["--owner=A11-932", "--limit=a11y-worker-7", "--trial=p@1.0.0", `--trial-core=${"7".repeat(40)}`];

test("A11-1134: a trial of box 7 passes both plays' gates with boxes 2 to 5 parked and off, and no flag", async () => {
  for (const args of [TRIAL, [...TRIAL, "--allow-offline=a11y-worker-2"]]) {
    const deploy = await gate("deploy.yml", "a11y-worker-7", deployArgs(args, { lease: "l" }));
    assert.equal(deploy.refusal, null);
    assert.ok(deploy.lines.includes("a11y-worker-2 is left out: parked since 2026-12-22: no answer to Wake on LAN"), deploy.lines.join("\n"));
    assert.equal(deploy.lines.filter((line) => line.includes("is left out")).length, 4);
    assert.equal((await gate("own-nvda.yml", "a11y-worker-7", ownNvdaPlayArgs(args, { lease: "l" }))).refusal, null);
  }
});

test("A11-1134: a box that is off and not parked still refuses, and so does a run over the whole fleet", async () => {
  // A11-1175: a box the run does not name holds nothing, off or not.
  assert.equal((await gate("deploy.yml", "a11y-worker-7", [], [6])).refusal, null);
  for (const limit of [undefined, "a11y_workers"]) assert.match(String((await gate("deploy.yml", limit, [], [6])).refusal), /off the network: {2}a11y-worker-6\n/);
  // A11-1180: the parked boxes outside a limited provision hold nothing either.
  assert.equal((await gate("provision-role.yml", "a11y-worker-7")).refusal, null);
  // A parked box that the run names still holds it.
  assert.match(String((await gate("deploy.yml", "a11y-worker-2,a11y-worker-7")).refusal), /off the network: {2}a11y-worker-2\n/);
});

test("A11-1134: a parked box is no target of own-nvda.yml or of a trial", async () => {
  assert.match(String((await gate("own-nvda.yml", "a11y-worker-2,a11y-worker-7")).refusal), /REFUSING own-nvda\.yml: a11y-worker-2 \(parked since 2026-12-22: .*\): a parked box/);
  // A box parked since its put-on can still have our NVDA taken off.
  assert.equal((await gate("own-nvda.yml", "a11y-worker-2", ["--off"])).refusal, null);
  const probes = [2, 7].map((n) => ({ name: NAME(n), state: "ready" }));
  const parked = new Map([["a11y-worker-2", { since: "2026-12-22", reason: "gone" }]]);
  const named = unleasedTrialTargets({ limitFlag: "a11y-worker-2", probes, leasedNow: () => ({}), parked });
  assert.match("refusal" in named ? named.refusal : "", /a11y-worker-2 \(parked since 2026-12-22: gone\)/);
  const all = unleasedTrialTargets({ limitFlag: undefined, probes, leasedNow: () => ({}), parked });
  assert.deepEqual("boxes" in all && [all.boxes, all.leftOut], [["a11y-worker-7"], [{ name: "a11y-worker-2", state: "parked since 2026-12-22: gone" }]], "left out though it answers");
});

const PIN_RUN = ownNvdaRun({ owner: "A11-932", off: false, pinPath: undefined }) as OwnNvdaRun;

const run = (over: Partial<GatedRun>): GatedRun => ({ chosen: "own-nvda.yml", ref: "main", limitFlag: "w3", serialFlag: undefined, allowEdgeDowngrade: false, apply: false,
  displayMode: undefined, layerCommits: {}, moved: [], followBudgetMs: 1, trial: null, ownNvda: PIN_RUN, ...over });

type Health = { reachable: boolean; health?: { busy?: boolean } };
const IDLE: Health = { reachable: true, health: { busy: false } };

/** `--preflight` over the control machine: its exit status, and the refusal. */
async function preflight(control: ControlMachine, given: Partial<GatedRun>, { health = IDLE, fleet = ["w3", "w4"] } = {}) {
  const said: string[] = [];
  const real = { out: process.stdout.write, err: process.stderr.write };
  process.stdout.write = process.stderr.write = ((chunk: unknown) => { said.push(String(chunk)); return true; }) as typeof process.stdout.write;
  let status = 0;
  try {
    await preflightBehindGates(run(given), { ssh: control.sh, checkRef: () => {}, buildPin: async () => {}, probe: async () => health,
      readFleet: () => ({ workers: fleet.map((name) => ({ name, url: "u" })), refusal: null }), exit: ((code: number) => { status = code; }) as (code: number) => never });
  } finally {
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
  return { status, said: said.join("") };
}

async function onControl(body: (control: ControlMachine) => Promise<void>): Promise<void> {
  const control = controlMachine();
  try { await body(control); } finally { control.dispose(); }
}

const record = (owner: string, over: Partial<TrialRecord> = {}): TrialRecord => ({ box: "w3", owner, release: "p@1", code: "c", core: "d", startedAt: "2026-12-29T00:00:00Z", ...over });
const seed = (control: ControlMachine, records: TrialRecord[]) => control.sh(writeTrialsCommand(records));
const TRIALLED = { staged: { package: "p", version: "1.0.0", code: "c", core: "d" }, owner: "A11-932" };

test("A11-1134: a preflight that passes writes nothing and removes no finished unit", () => onControl(async (control) => {
  control.setUnit("a11y-fleet-deploy-old.service", { description: "a11y-deploy:trial:2026-12-29T00:00:00Z:w3", sub: "exited" });
  const passed = await preflight(control, {});
  assert.equal(passed.status, 0, passed.said);
  assert.match(passed.said, /every gate passed; nothing was changed/);
  assert.deepEqual(control.records(), []);
  assert.ok("a11y-fleet-deploy-old.service" in control.units());
  assert.equal((await preflight(control, { chosen: "deploy.yml", ownNvda: null, trial: TRIALLED })).status, 0);
  assert.deepEqual(control.records(), [], "the trial is not booked");
}));

test("A11-1134: another ticket's record on a box refuses both plays' preflight", () => onControl(async (control) => {
  seed(control, [record("A11-1", { ownNvda: "x" })]);
  for (const given of [{}, { chosen: "deploy.yml", ownNvda: null, trial: TRIALLED }]) {
    const refused = await preflight(control, given);
    assert.equal(refused.status, 2, refused.said);
    assert.match(refused.said, /w3 \(A11-1\)/);
  }
}));

test("A11-1134: trial records that cannot be read refuse the preflight", () => onControl(async (control) => {
  seed(control, []);
  control.sh("echo 'not json' > /var/lib/a11y-fleet-trials/trials.json");
  const refused = await preflight(control, {});
  assert.equal(refused.status, 2, refused.said);
  assert.match(refused.said, /REFUSING own-nvda\.yml: .*Nothing was changed/s);
}));

test("A11-1134: a play running on a named box refuses; one on another box does not", () => onControl(async (control) => {
  control.setUnit("a11y-fleet-deploy-other.service", { description: "a11y-deploy:trial:2026-12-29T00:00:00Z:w4" });
  assert.equal((await preflight(control, {})).status, 0);
  control.setUnit("a11y-fleet-deploy-mine.service", { description: "a11y-deploy:trial:2026-12-29T00:00:00Z:w3" });
  const refused = await preflight(control, {});
  assert.equal(refused.status, 2);
  assert.match(refused.said, /a play is running on w3/);
}));

test("A11-1134: own-nvda.yml's preflight reads each box: silent and busy refuse a put-on, and a put-back lets a silent one through", () => onControl(async (control) => {
  const off = { ownNvda: ownNvdaRun({ owner: "A11-932", off: true, pinPath: undefined }) as OwnNvdaRun };
  assert.match((await preflight(control, {}, { health: { reachable: false } })).said, /w3 does not answer \/health/);
  assert.equal((await preflight(control, off, { health: { reachable: false } })).status, 0);
  for (const health of [{ reachable: true, health: { busy: true } }, { reachable: true, health: {} }]) {
    for (const given of [{}, off]) assert.match((await preflight(control, given, { health })).said, /w3 is busy/);
  }
  assert.match((await preflight(control, { limitFlag: "w9" })).said, /w9 is not a worker in the inventory/);
  assert.match((await preflight(control, {}, { fleet: ["w3"] })).said, /must leave at least one worker out/);
  // deploy.yml has its own busy guard, and reads no box here.
  assert.equal((await preflight(control, { chosen: "deploy.yml", ownNvda: null }, { health: { reachable: false } })).status, 0);
}));

test("A11-1163: the preflight does not refuse a silent box the run will wake, and writes nothing", () => onControl(async (control) => {
  const silent = { health: { reachable: false } };
  assert.equal((await preflight(control, { wake: ["w3"] }, silent)).status, 0);
  assert.match((await preflight(control, { wake: ["w4"] }, silent)).said, /w3 does not answer \/health/);
  assert.deepEqual([control.held(), control.records()], [{}, []]);
}));

test("A11-1134: --own-nvda-dir takes only the kept folders, and reaches the play beside a named pin or alone", () => {
  const flags = (argv: string[], chosen = "own-nvda.yml") => boxRunFlags({ chosen, limitFlag: "w3", argv: ["--owner=A11-932", ...argv] });
  for (const dir of ["/var/lib/a11y/own-nvda", "/var/lib/a11y/own-nvda-52", "/var/lib/a11y/own-nvda-trials/A11-932/52"]) {
    const parsed = flags([`--own-nvda-dir=${dir}`]);
    assert.equal("refusal" in parsed ? parsed.refusal : ownNvdaExtraVars(parsed.ownNvda!), ` -e own_nvda_state=present -e '{"own_nvda_archive_dir":"${dir}"}'`);
  }
  for (const dir of ["/var/lib/a11y/own-nvdax", "/var/lib/a11y/own-nvda-1/../..", "/etc", "/var/lib/a11y/own-nvda-' ; reboot"]) {
    assert.ok("refusal" in flags([`--own-nvda-dir=${dir}`]), dir);
  }
  assert.ok("refusal" in flags(["--off", "--own-nvda-dir=/var/lib/a11y/own-nvda"]));
  assert.ok("refusal" in flags(["--own-nvda-dir=/var/lib/a11y/own-nvda", "--lease=l"], "deploy.yml"));
});

test("A11-1134: own-nvda.yml waits only under a lease, and --own-nvda-follows is a leased deploy's", () => {
  const flags = (chosen: string, argv: string[]) => boxRunFlags({ chosen, limitFlag: "w3", argv: ["--owner=A11-932", ...argv] });
  const waited = flags("own-nvda.yml", ["--wait=10", "--lease=l"]);
  assert.equal("waitMinutes" in waited && waited.waitMinutes, 10);
  assert.ok("refusal" in flags("own-nvda.yml", ["--wait=10"]));
  assert.ok("refusal" in flags("sleep.yml", ["--wait=10", "--lease=l"]));
  const follows = flags("deploy.yml", ["--own-nvda-follows", "--lease=l"]);
  assert.equal("ownNvdaFollows" in follows && follows.ownNvdaFollows, true);
  assert.ok("refusal" in flags("deploy.yml", ["--own-nvda-follows"]));
  assert.ok("refusal" in flags("own-nvda.yml", ["--own-nvda-follows", "--lease=l"]));
});

test("A11-1134: the play of a deploy that our NVDA follows is told so", () => {
  for (const ownNvdaFollows of [true, false]) {
    const sent: string[] = [];
    startPlaybookUnit({ chosen: "deploy.yml", limitFlag: "a11y-worker-7", serialFlag: undefined, allowEdgeDowngrade: false, apply: false, displayMode: undefined, layerCommits: {},
      aim: { addresses: {}, workers: [] }, startedAt: "2026-12-29T00:00:00Z", ownNvdaFollows }, { ssh: (command) => { sent.push(command); return ""; }, declaredCore: () => "1".repeat(40) });
    assert.equal(sent.join("\n").includes(" -e own_nvda_follows=true"), ownNvdaFollows);
  }
});
