// no-token: gh -- `finishRun`, `runBehindTheGates` and `startPlaybookUnit` run with `ssh`, the lock and `exit` injected; nothing reaches the fleet-hold read, which is the only `gh` call.
/**
 * A11-983: a trial deploy leases its boxes and records them before the unit starts. On 2026-12-24 a job was given two boxes a trial deploy was converging.
 *
 * The control plane is a directory: the commands the dispatcher sends run under a real `sh`, with the real `deploy-lease.ts` over a real ledger and the real
 * trial file commands. Only the unit's start, its state and its journal are stand-ins. Nothing reaches a box.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { finishRun, runBehindTheGates, startPlaybookUnit, unleasedTrialTargets } from "../fleet-playbook.ts";
import { LeaseLedger } from "./ledger.ts";
import { ledgerPathIn } from "./paths.ts";
import { leasedBoxes, releaseDeployLease, takeForDeploy } from "./deploy-lease.ts";
import { TRIALS_DIR, parseTrials } from "../fleet-trials.ts";
import type { TrialRecord } from "../fleet-trials.ts";
import { readTrialsHere } from "../fleet-trials-here.ts";
import { harness } from "../fleet-jobs/runner.fixture.ts";
import { remote as jobServiceRemote } from "../fleet-jobs/remote.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const TRIAL = { package: "@a11ign/screenreader-worker", version: "0.30.7", code: "e0750baae1d7c498", core: "7".repeat(40), owner: "A11-932" };
const EARLIER: TrialRecord = { box: "w3", owner: "A11-900", release: "@a11ign/screenreader-worker@0.30.6", code: "aaaa", core: "6".repeat(40), startedAt: "2026-12-23T00:00:00Z" };

class Exit extends Error {
  status: number;
  constructor(status: number) { super(`exit ${status}`); this.status = status; }
}
const exit = (status: number): never => { throw new Exit(status); };

/** What `run` wrote to stdout and stderr, and the status it exited with (0 when it returned). */
async function observed(run: () => unknown): Promise<{ status: number; out: string }> {
  const written: string[] = [];
  const real = { out: process.stdout.write, err: process.stderr.write };
  const keep = ((chunk: unknown) => { written.push(String(chunk)); return true; }) as typeof process.stdout.write;
  process.stdout.write = keep;
  process.stderr.write = keep;
  try {
    await run();
    return { status: 0, out: written.join("") };
  } catch (error) {
    if (!(error instanceof Exit)) throw error;
    return { status: error.status, out: written.join("") };
  } finally {
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
}

/** What a command asks of the control plane, as the order tests name it. */
function stepOf(command: string): string {
  if (command.includes("deploy-lease.ts take")) return "lease";
  if (command.includes("deploy-lease.ts release")) return "release";
  if (command.includes("deploy-lease.ts hold")) return "renew";
  if (command.startsWith("if ")) return "read records";
  if (command.includes("trials.json")) return "write records";
  if (command.startsWith("exec 9>")) return "unit";
  return "other";
}

/** `fail` throws for a step, with ssh's or the control plane's exit status. */
function plane({ fail = {} as Record<string, number | null> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "deploy-lease-"));
  const ledger = new LeaseLedger(ledgerPathIn(root));
  const trialsPath = join(root, "trials.json");
  const steps: string[] = [];
  const ssh = (command: string): string => {
    const step = stepOf(command);
    steps.push(step);
    if (step in fail) throw Object.assign(new Error(`${step} failed`), { status: fail[step] ?? undefined });
    if (step === "unit" || step === "other") return "";
    const local = command.replaceAll(TRIALS_DIR, root).replace(/^cd \/root\/control && \/usr\/bin\/node --import \S+ /, `cd '${REPO}' && '${process.execPath}' `);
    return execFileSync("sh", ["-c", local], { encoding: "utf8", stdio: "pipe", env: { ...process.env, A11Y_FLEET_LEASES_DIR: root } });
  };
  const records = (): TrialRecord[] => (parseTrials(existsSync(trialsPath) ? readFileSync(trialsPath, "utf8") : "") as { records: TrialRecord[] }).records;
  return {
    ssh, steps, ledger, trialsPath, records,
    write: (entries: TrialRecord[]) => writeFileSync(trialsPath, JSON.stringify(entries)),
    held: () => ledger.held(),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}
type Plane = ReturnType<typeof plane>;

/** The unit is started: what follows it is another test's. */
class Started extends Error {}

/** The claim and its end, which this plane has no lock file for. */
const lockOf = (control: Plane) => ({
  claim: () => { control.steps.push("lock"); return { refusal: null, notice: null }; },
  endLock: () => { control.steps.push("end lock"); },
});

/** A trial's run on `boxes`, the gates and the start for real, up to the unit's start. */
async function deploy(control: Plane, boxes = "w3") {
  return observed(() => runBehindTheGates({ chosen: "deploy.yml", ref: "HEAD", limitFlag: boxes, serialFlag: undefined, allowEdgeDowngrade: false, apply: false,
    displayMode: undefined, layerCommits: {}, moved: [], followBudgetMs: 60_000, trial: { staged: TRIAL, owner: TRIAL.owner } }, {
    exit, wait: async () => {}, writeIdentity: async () => ({ addresses: {}, workers: [] }), putPlaneOnRef: async () => true, ...lockOf(control), ssh: control.ssh,
    startUnit: (call) => {
      startPlaybookUnit(call, { ssh: control.ssh, declaredCore: () => "1".repeat(40), endLock: lockOf(control).endLock, exit });
      throw new Started();
    },
  })).catch((error: unknown) => {
    if (!(error instanceof Started)) throw error;
    return { status: 0, out: "" };
  });
}

/** The lease the last deploy on `control` took. */
const deployLease = (control: Plane): string => Object.values(control.held()).flat().find((id) => id.startsWith("fleet-deploy:"))!;

/** A job service over the same ledger and the same trial file as the control plane. */
const service = (control: Plane) => harness({ trials: () => readTrialsHere(control.trialsPath) }, { ledger: control.ledger });
const boxesOf = (t: ReturnType<typeof service>, id: string): string[] => [...new Set(t.state(id).captures.map((c) => c.box))].sort();

test("A11-983: the incident replayed: a count job never gets the box a trial deploy booked, while the lease is held or after it is released", async () => {
  const control = plane();
  const t = service(control);
  try {
    assert.equal((await deploy(control)).status, 0);
    const lease = deployLease(control);
    assert.match(lease, /^fleet-deploy:A11-932:/);
    assert.deepEqual(control.held(), { w3: [lease] });
    const during = t.submit({ kind: "count", count: 2 });
    await t.drain();
    assert.deepEqual(boxesOf(t, during), ["w2", "w4"]);
    control.ledger.releaseAll(lease);
    const after = t.submit({ kind: "count", count: 2 });
    await t.drain();
    assert.deepEqual(boxesOf(t, after), ["w2", "w4"]);
  } finally { t.done(); control.dispose(); }
});

test("A11-983: a job that names a box under the deploy's lease stays queued, then fails naming the owner and the release", async () => {
  const control = plane();
  const t = service(control);
  try {
    await deploy(control);
    const id = t.submit({ kind: "named", names: ["w3"] });
    await t.drain();
    assert.equal(t.store.readState(id), null, "queued");
    control.ledger.releaseAll(deployLease(control));
    await t.drain();
    assert.equal(t.state(id).state, "failed");
    assert.match(t.state(id).reason ?? "", /^w3 is on A11-932's trial of @a11ign\/screenreader-worker@0\.30\.7 since \d{4}-\S+Z; put it back with pnpm run fleet:deploy$/);
    assert.deepEqual(t.asked, [], "nothing was sent to the box");
  } finally { t.done(); control.dispose(); }
});

test("A11-983: the records are written before the unit starts, one per box named, and the order is lease, lock, records, unit", async () => {
  const control = plane();
  try {
    await deploy(control, "w3,w4");
    assert.deepEqual(control.steps, ["lease", "renew", "lock", "read records", "write records", "renew", "unit"]);
    assert.deepEqual(control.records().map(({ box, owner, release, code, core }) => ({ box, owner, release, code, core })),
      ["w3", "w4"].map((box) => ({ box, owner: "A11-932", release: "@a11ign/screenreader-worker@0.30.7", code: TRIAL.code, core: TRIAL.core })));
    const lease = control.ledger.leaseOf(deployLease(control))!;
    assert.deepEqual([lease.kind, lease.label], ["maintain", "A11-932"]);
    // Renewed just before the start to the whole length, so it ends at least that long after the take.
    const length = lease.expiresAt - lease.takenAt;
    assert.ok(length >= 6 * 60_000 && length < 7 * 60_000, String(length));
  } finally { control.dispose(); }
});

const RECAP = "PLAY RECAP *********\nw3 : ok=12 changed=3 unreachable=0 failed=0\n";
const state = (sub: string, invocation: string) => `InvocationID=${invocation}\nActiveState=active\nSubState=${sub}\nExecMainStatus=0\nExecMainStartTimestamp=x\n`;

/** `runBehindTheGates` with the real start over the plane; `ends` is what the unit reads as after it started. */
async function gatedTrial(control: Plane, ends: string[]) {
  const queue = ["InvocationID=\nActiveState=inactive\nSubState=dead\n", ...ends];
  return observed(() => runBehindTheGates({ chosen: "deploy.yml", ref: "HEAD", limitFlag: "w3", serialFlag: undefined, allowEdgeDowngrade: false, apply: false,
    displayMode: undefined, layerCommits: {}, moved: [], followBudgetMs: 60_000, trial: { staged: TRIAL, owner: TRIAL.owner } }, {
    exit, wait: async () => {}, writeIdentity: async () => ({ addresses: {}, workers: [] }), putPlaneOnRef: async () => true, endLock: () => {},
    claim: () => ({ refusal: null, notice: null }),
    ssh: (command) => {
      if (command.startsWith("journalctl")) return RECAP;
      if (command.startsWith("systemctl show")) return queue.length > 1 ? queue.shift()! : queue[0]!;
      return control.ssh(command);
    },
    startUnit: (call) => startPlaybookUnit(call, { ssh: control.ssh, declaredCore: () => "1".repeat(40), exit }),
  }));
}

test("A11-983: after the play the lease is released and the records are not written again; another run's unit keeps it", async () => {
  const one = "1".repeat(32);
  for (const [end, released] of [[state("exited", one), true], [state("running", "2".repeat(32)), false]] as const) {
    const control = plane();
    try {
      await gatedTrial(control, [state("running", one), end]);
      assert.deepEqual(control.steps.filter((step) => step !== "other" && step !== "renew"), ["lease", "read records", "write records", "unit", ...(released ? ["release"] : [])]);
      assert.equal("w3" in control.held(), !released);
      assert.equal(control.records().length, 1);
    } finally { control.dispose(); }
  }
});

test("A11-983: a refused lease exits 2 with no record written and no unit started, naming the box and its holder", async () => {
  const control = plane();
  try {
    control.ledger.tryTake({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "A11-930", boxes: ["w3"] });
    const { status, out } = await deploy(control, "w3,w4");
    assert.equal(status, 2);
    assert.match(out, /w3 is held by fleet-jobs:j/);
    assert.deepEqual(control.steps, ["lease"], "no claim is made for boxes that were not leased");
    assert.deepEqual(control.held(), { w3: ["fleet-jobs:j"] }, "all or none: w4 is not taken");
    assert.equal(existsSync(control.trialsPath), false);
  } finally { control.dispose(); }
});

test("A11-983: records that cannot be read or written release the lease, end the lock and exit 1", async () => {
  for (const spoil of ["unreadable", "write"] as const) {
    const control = plane(spoil === "write" ? { fail: { "write records": 1 } } : {});
    try {
      if (spoil === "unreadable") writeFileSync(control.trialsPath, "{oops");
      const { status, out } = await deploy(control);
      assert.equal(status, 1, out);
      assert.deepEqual(control.held(), {});
      assert.equal(control.steps.includes("unit"), false);
      assert.deepEqual(control.steps.slice(-2), ["end lock", "release"]);
      if (spoil === "unreadable") assert.equal(readFileSync(control.trialsPath, "utf8"), "{oops", "untouched");
    } finally { control.dispose(); }
  }
});

test("A11-983: a write whose answer was lost after it landed is undone, so no box reads as on a trial that never started", async () => {
  const control = plane();
  try {
    control.write([EARLIER]);
    let writes = 0;
    const lossy = { ...control, ssh: (command: string) => {
      const answer = control.ssh(command);
      if (stepOf(command) === "write records" && ++writes === 1) throw Object.assign(new Error("ssh"), { status: 255 });
      return answer;
    } };
    const { status } = await deploy(lossy, "w3,w4");
    assert.equal(status, 1);
    assert.deepEqual(control.records(), [EARLIER]);
    assert.deepEqual(control.held(), {});
  } finally { control.dispose(); }
});

test("A11-983: the release is asked quietly, so its answer is not printed into the deploy's output", () => {
  const asked: unknown[] = [];
  releaseDeployLease("fleet-deploy:A11-932:1", (_command, options) => { asked.push(options); return ""; });
  assert.deepEqual(asked, [{ capture: true }]);
});

test("A11-983: a unit the control plane says did not start puts the records back as they were and releases the lease", async () => {
  const control = plane({ fail: { unit: 1 } });
  try {
    control.write([EARLIER]);
    const { status } = await deploy(control, "w3,w4");
    assert.equal(status, 1);
    assert.deepEqual(control.records(), [EARLIER], "w3 has its earlier record again and w4 has none");
    assert.deepEqual(control.held(), {});
    assert.ok(control.steps.includes("end lock"));
  } finally { control.dispose(); }
});

test("A11-983: ssh's own failure may have started the unit, so it leaves the lease and the records", async () => {
  for (const [unit, exits] of [[255, 255], [null, 1]] as const) {
    const control = plane({ fail: { unit } });
    try {
      const { status, out } = await deploy(control);
      assert.equal(status, exits, String(unit));
      assert.deepEqual(Object.keys(control.held()), ["w3"], String(unit));
      assert.deepEqual(control.records().map((record) => record.box), ["w3"], String(unit));
      assert.equal(control.steps.includes("release"), false, String(unit));
      assert.ok(control.steps.includes("end lock"), String(unit));
      assert.match(out, /trial records are kept and the lease is left to lapse/, String(unit));
    } finally { control.dispose(); }
  }
});

test("A11-1094: a start refused for a play on the boxes, or one that could not be read, started nothing: records, lease and claim go back", async () => {
  for (const unit of [75, 69]) {
    const control = plane({ fail: { unit } });
    try {
      control.write([EARLIER]);
      const { status, out } = await deploy(control, "w3,w4");
      assert.equal(status, 2, String(unit));
      assert.match(out, /REFUSING deploy\.yml: a play is running on w3, w4 or over the whole fleet/, String(unit));
      assert.deepEqual(control.records(), [EARLIER], String(unit));
      assert.deepEqual(control.held(), {}, String(unit));
      assert.ok(control.steps.includes("end lock"), String(unit));
    } finally { control.dispose(); }
  }
});

test("A11-983: a take whose answer was lost is released, and nothing is started", async () => {
  const control = plane({ fail: { lease: 255 } });
  try {
    const { status, out } = await deploy(control);
    assert.equal(status, 2);
    assert.match(out, /Could not ask is not may proceed/);
    assert.deepEqual(control.steps, ["lease", "release"]);
  } finally { control.dispose(); }
});

test("A11-983: with no --limit a leased box is left out and named with its holder; a drift check's read is not a lease to leave it for", () => {
  const control = plane();
  try {
    control.ledger.tryTake({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "A11-930", boxes: ["w3"] });
    control.ledger.tryTake({ id: "d", holder: "fleet-drift:d", kind: "read", label: "fleet-drift", boxes: ["w2"] });
    const listing = jobServiceRemote(["lease-list"], { store: undefined as never, ledger: control.ledger });
    const probes = ["w2", "w3", "w4"].map((name) => ({ name, state: "ready" }));
    const targets = unleasedTrialTargets({ limitFlag: undefined, probes, leasedNow: () => leasedBoxes(listing.stdout) });
    assert.deepEqual(targets, { boxes: ["w2", "w4"], warning: null, leftOut: [{ name: "w3", state: "leased by fleet-jobs:j" }] });
    const named = unleasedTrialTargets({ limitFlag: "w3", probes, leasedNow: () => { throw new Error("a named box is the lease's to refuse"); } });
    assert.ok(!("refusal" in named));
  } finally { control.dispose(); }
});

test("A11-983: a box held only by a read is asked again, for so long and no longer; a capture is never waited for", async () => {
  const control = plane();
  try {
    let clock = 0;
    let slept = 0;
    const take = { id: "fleet-deploy:x", owner: "A11-932", boxes: ["w3"], ttlMs: 1000 };
    const over = (release: number) => ({ now: () => clock, sleep: async (ms: number) => { clock += ms; if (++slept === release) control.ledger.releaseAll("d"); } });
    const read = () => control.ledger.tryTake({ id: "d", holder: "fleet-drift:d", kind: "read", label: "fleet-drift", boxes: ["w3"] });
    read();
    assert.equal((await takeForDeploy(control.ledger, take, over(2))).taken, true);
    control.ledger.releaseAll(take.id);
    read(); clock = 0; slept = 0;
    assert.equal((await takeForDeploy(control.ledger, take, over(-1))).taken, false);
    assert.equal(clock, 60_000);
    control.ledger.releaseAll("d");
    control.ledger.tryTake({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "A11-930", boxes: ["w3"] });
    slept = 0;
    assert.equal((await takeForDeploy(control.ledger, take, over(-1))).taken, false);
    assert.equal(slept, 0);
  } finally { control.dispose(); }
});

test("A11-983: a partly failed trial still exits 6, the dropped box keeps its record, and a put-back that reads it back clears it", async () => {
  const control = plane();
  try {
    await deploy(control, "w3,w4");
    const log = `ok: [w3] => { "msg": "w3 at abc serving ${TRIAL.code} (expected ${TRIAL.code})" }\n${RECAP}w4 : ok=2 changed=0 unreachable=0 failed=1\n`;
    const trial = { staged: TRIAL, owner: TRIAL.owner };
    const partial = await observed(() => finishRun({ chosen: "deploy.yml", outcome: { status: 2, replaced: false, log }, limitFlag: "w3,w4", trial, startedAt: new Date().toISOString() }, { exit, ssh: control.ssh }));
    assert.equal(partial.status, 6, partial.out);
    assert.deepEqual(control.records().map((record) => record.box), ["w3", "w4"]);
    const back = `ok: [w4] => { "msg": "w4 at abc serving aaaa (expected aaaa)" }\nPLAY RECAP *********\nw4 : ok=12 changed=3 unreachable=0 failed=0\n`;
    await observed(() => finishRun({ chosen: "deploy.yml", outcome: { status: 0, replaced: false, log: back }, limitFlag: "w4", trial: null, startedAt: new Date().toISOString() }, { exit, ssh: control.ssh }));
    assert.deepEqual(control.records().map((record) => record.box), ["w3"]);
  } finally { control.dispose(); }
});

test("A11-1094: a claim that cannot be asked releases the lease that was taken for it", async () => {
  const control = plane();
  try {
    await assert.rejects(runBehindTheGates({ chosen: "deploy.yml", ref: "HEAD", limitFlag: "w3", serialFlag: undefined, allowEdgeDowngrade: false, apply: false,
      displayMode: undefined, layerCommits: {}, moved: [], followBudgetMs: 60_000, trial: null }, {
      exit, ssh: control.ssh, claim: () => { throw new Error("the lock could not be asked"); },
    }), /the lock could not be asked/);
    assert.deepEqual([control.steps.at(-1), control.held()], ["release", {}]);
  } finally { control.dispose(); }
});
