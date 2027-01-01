/**
 * A11-901: on 2026-12-22 a second `fleet:deploy` stopped the first mid-reboot, and the first printed `deploy.yml completed`.
 *
 * Nothing here reaches a control plane: the generated start command runs under a real `sh` and `flock` against stand-in service-manager
 * programs on `PATH` that log their calls, and the follower is fed one reading per poll.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finishRun, followUnit, refuseRunningPlay, runBehindTheGates, startPlaybookUnit, type FollowOutcome } from "./fleet-playbook.ts";
import { deployDescription, followVerdict, isInProgress, parseDeployDescription, parseUnitState, boxDeployUnit, isDeployUnit } from "./fleet-play-unit.ts";
import { driftFrom } from "./fleet-jobs/drift.ts";

const UNIT = "a11y-fleet-deploy";
const FIRST = "1".repeat(32);
const SECOND = "2".repeat(32);
const SINCE = "Tue 2026-12-22 18:00:36 UTC";

const reading = ({ invocation = FIRST, active = "active", sub = "running", status = "0", since = SINCE } = {}) =>
  `InvocationID=${invocation}\nActiveState=${active}\nSubState=${sub}\nExecMainStatus=${status}\nExecMainStartTimestamp=${since}\n`;

const RUNNING = reading();
const STOPPING = reading({ active: "deactivating", sub: "stop-sigterm" });
const REPLACED = reading({ invocation: SECOND });
const ENDED = reading({ sub: "exited" });
const GONE = reading({ invocation: "", active: "inactive", sub: "dead", since: "" });

class Exit extends Error {
  status: number;
  constructor(status: number) { super(`exit ${status}`); this.status = status; }
}
const exit = (status: number): never => { throw new Exit(status); };

/** What was written to stdout and stderr while `run` ran, and the status it exited with (0 when it returned). */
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

// ---- the start -------------------------------------------------------------------------------------------

/** A control plane in a directory: `/run` is under it, and the unit's state is a file the stand-ins read and write. */
function plane() {
  const root = mkdtempSync(join(tmpdir(), "play-unit-"));
  const stateFile = join(root, "state");
  const calls = join(root, "calls");
  const stand = (name: string, body: string) => {
    writeFileSync(join(root, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\n${body}\n`);
    chmodSync(join(root, name), 0o755);
  };
  writeFileSync(stateFile, GONE);
  stand("systemctl", `[ "$1" != show ] || cat '${stateFile}'`);
  stand("systemd-run", `printf '%s\\n' InvocationID=${FIRST} ActiveState=active SubState=running ExecMainStatus=0 'ExecMainStartTimestamp=${SINCE}' > '${stateFile}'`);
  const ssh = (command: string) => execFileSync("sh", ["-c", command.replaceAll("/run/", `${root}/`)],
    { encoding: "utf8", env: { ...process.env, PATH: `${root}:${process.env.PATH}` } });
  return {
    ssh,
    override: join(root, `${UNIT}.addresses.yml`),
    set: (state: string) => writeFileSync(stateFile, state),
    calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []),
    forget: () => rmSync(calls, { force: true }),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** `startPlaybookUnit` for real against that control plane: what it exited with, what it said, and whether it shortened the lock. */
async function start(ssh: (command: string) => string) {
  const shortened: string[] = [];
  const result = await observed(() => startPlaybookUnit({ chosen: "deploy.yml", limitFlag: "a11y-worker-8", serialFlag: undefined,
    allowEdgeDowngrade: false, apply: false, displayMode: undefined, layerCommits: {}, aim: { addresses: {}, workers: [] }, startedAt: "2026-12-28T00:00:00.000Z" },
  { ssh, declaredCore: () => "7".repeat(40), endLock: (chosen) => { shortened.push(chosen); }, exit }));
  return { ...result, shortened };
}

const stopsAndStarts = (calls: string[]) => calls.filter((call) => !call.startsWith("systemctl show") && !call.startsWith("systemctl list-units"));

test("A11-901: a second start that passed the early check is refused on the control plane: nothing is stopped, the override and the lock stay", async () => {
  const control = plane();
  try {
    assert.equal((await start(control.ssh)).status, 0, "the first start runs");
    writeFileSync(control.override, "the first run's override\n");
    control.forget();
    const second = await start(control.ssh);
    assert.equal(second.status, 2);
    assert.match(second.out, /REFUSING deploy\.yml: it is already running as a11y-fleet-deploy, since Tue 2026-12-22 18:00:36 UTC/);
    assert.match(second.out, /started no play and stopped none/);
    assert.match(second.out, /If it is hung, stop it with: pnpm run fleet:stop -e unit=a11y-fleet-deploy\n/);
    assert.deepEqual(stopsAndStarts(control.calls()), [], "neither stop, reset-failed nor systemd-run");
    assert.equal(readFileSync(control.override, "utf8"), "the first run's override\n");
    assert.deepEqual(second.shortened, [], "the first play still walks the fleet under the lock");
  } finally { control.dispose(); }
});

test("A11-901: the remote command itself exits 75 for every in-progress state, and for a state it cannot read", async () => {
  const inProgress = [RUNNING, STOPPING, reading({ active: "activating", sub: "start" }), reading({ active: "reloading", sub: "reload" })];
  for (const [state, expected] of [...inProgress.map((state) => [state, 75] as const), ["", 69] as const]) {
    const control = plane();
    try {
      control.set(state);
      let status: number | undefined;
      await start((command) => {
        try { return control.ssh(command); } catch (error) {
          status ??= (error as { status?: number }).status;
          throw error;
        }
      });
      assert.equal(status, expected, state || "unreadable");
      assert.deepEqual(stopsAndStarts(control.calls()), [], state || "unreadable");
    } finally { control.dispose(); }
  }
});

test("A11-901: an ended unit, `active (exited)` or `failed`, is cleared and the new one starts", async () => {
  for (const state of [ENDED, reading({ active: "failed", sub: "failed", status: "2" }), GONE]) {
    const control = plane();
    try {
      control.set(state);
      writeFileSync(control.override, "an earlier run's override\n");
      const result = await start(control.ssh);
      assert.equal(result.status, 0, result.out);
      assert.deepEqual(stopsAndStarts(control.calls()).map((call) => call.split(" ").slice(0, 2).join(" ")),
        [`systemctl stop`, `systemctl reset-failed`, `systemd-run --unit=${UNIT}`]);
      assert.equal(existsSync(control.override), false, "this run has no override, so the earlier one is gone");
    } finally { control.dispose(); }
  }
});

test("A11-901: a start that fails for any other reason still shortens the lock", async () => {
  const result = await start(() => { throw Object.assign(new Error("ssh"), { status: 255 }); });
  assert.equal(result.status, 255);
  assert.deepEqual(result.shortened, ["deploy.yml"]);
});

test("A11-901: a start that cannot read the state says so, never that the play is running, and leaves the lock", async () => {
  const control = plane();
  try {
    control.set("");
    const result = await start(control.ssh);
    assert.equal(result.status, 2);
    assert.match(result.out, /REFUSING deploy\.yml: could not read whether a11y-fleet-deploy is running/);
    assert.doesNotMatch(result.out, /already running/);
    assert.deepEqual(result.shortened, []);
  } finally { control.dispose(); }
});

test("A11-901: the refusal at the start survives a second read that fails", async () => {
  const result = await start((command) => {
    throw Object.assign(new Error("ssh"), { status: command.startsWith("exec 9>") ? 75 : 255 });
  });
  assert.equal(result.status, 2);
  assert.match(result.out, /already running as a11y-fleet-deploy\. .*taken the fleet lock/);
});

test("A11-1248: a fleet run refused by a deploy of named boxes does not call its own ended unit running, or offer to stop it", async () => {
  for (const [state, own] of [[ENDED, false], [GONE, false], [RUNNING, true], ["", true]] as const) {
    const result = await observed(() => startPlaybookUnit({ chosen: "deploy.yml", limitFlag: undefined, serialFlag: undefined, allowEdgeDowngrade: false, apply: false, displayMode: undefined,
      layerCommits: {}, aim: { addresses: {}, workers: [] }, startedAt: "2026-12-28T00:00:00.000Z" },
    { declaredCore: () => "7".repeat(40), endLock: () => {}, exit, ssh: (command) => {
      if (command.startsWith("exec 9>")) throw Object.assign(new Error("ssh"), { status: 75 });
      return state;
    } }));
    assert.equal(result.status, 2, result.out);
    assert.equal(/it is already running as a11y-fleet-deploy/.test(result.out), own, result.out);
    assert.equal(/fleet:stop -e unit=/.test(result.out), own, result.out);
    assert.equal(/a deploy of named boxes is running \(named above\)/.test(result.out), !own, result.out);
  }
});

// ---- the early check -------------------------------------------------------------------------------------

async function early(answer: () => string) {
  const asked: string[] = [];
  const result = await observed(() => refuseRunningPlay("deploy.yml", { ssh: (command) => { asked.push(command); return answer(); }, exit }));
  return { ...result, asked };
}

test("A11-901: the early check refuses a play in progress with exit 2, having only read", async () => {
  const { status, out, asked } = await early(() => RUNNING);
  assert.equal(status, 2);
  assert.match(out, /^REFUSING deploy\.yml: it is already running.*since Tue 2026-12-22 18:00:36 UTC\. This command changed nothing\./);
  assert.match(out, /journalctl -fu a11y-fleet-deploy/);
  assert.equal(asked.length, 1);
  assert.match(asked[0]!, /^systemctl show [^;&]* a11y-fleet-deploy 2>\/dev\/null \|\| true$/);
});

test("A11-901: the early check lets an ended or absent unit through, and refuses a state it cannot read", async () => {
  assert.equal((await early(() => ENDED)).status, 0);
  assert.equal((await early(() => GONE)).status, 0);
  for (const answer of [() => "", () => { throw new Error("ssh: no route to host"); }]) {
    const { status, out } = await early(answer);
    assert.equal(status, 2);
    assert.match(out, /REFUSING deploy\.yml: could not read whether a11y-fleet-deploy is running/);
  }
});

// ---- the follow ------------------------------------------------------------------------------------------

/** `followUnit` over one reading per poll (the last repeats), and the journal as it reads after the unit has ended. */
async function follow(readings: string[], journal = "TASK [Reboot]\n") {
  const queue = [...readings];
  let outcome: FollowOutcome | undefined;
  await observed(async () => {
    outcome = await followUnit(UNIT, 60_000, { wait: async () => {},
      ssh: (command) => (command.startsWith("journalctl") ? journal : queue.length > 1 ? queue.shift()! : queue[0]!) });
  });
  return outcome!;
}

const STARTED = "2026-12-28T00:00:00.000Z";
const noWait = async () => {};
const RECAP = "PLAY RECAP *********\na11y-worker-6 : ok=12 changed=3 unreachable=0 failed=0\n";

/** `finishRun` with the trial file as the control plane holds it, returning what it wrote there too. */
async function finish(outcome: FollowOutcome, records = "") {
  const written: string[] = [];
  const result = await observed(() => finishRun({ chosen: "deploy.yml", outcome, limitFlag: "a11y-worker-6", trial: null, startedAt: STARTED },
    { exit, wait: noWait, ssh: (command) => { if (command.startsWith("if ")) return records; written.push(command); return ""; } }));
  return { ...result, written };
}

test("A11-901: the incident replayed (running, stop-sigterm, a new invocation running) exits 7 and never says completed", async () => {
  const outcome = await follow([RUNNING, STOPPING, REPLACED]);
  assert.deepEqual({ status: outcome.status, replaced: outcome.replaced }, { status: null, replaced: true });
  const { status, out } = await finish(outcome);
  assert.equal(status, 7);
  assert.match(out, /deploy\.yml INTERRUPTED: the play was stopped or replaced before its result could be read\. A box may have been left mid-reboot\. Boxes in --limit: a11y-worker-6\./);
  assert.match(out, /Run the same command again/);
  assert.doesNotMatch(out, /completed/);
});

test("A11-901: a unit that disappears while it is followed is interrupted, not replaced", async () => {
  const outcome = await follow([RUNNING, GONE]);
  assert.deepEqual({ status: outcome.status, replaced: outcome.replaced }, { status: null, replaced: false });
  assert.equal((await finish(outcome)).status, 7);
});

test("A11-901: a unit already gone at the first reading has no journal of its own, so none is taken as evidence", async () => {
  const outcome = await follow([GONE], RECAP);
  assert.deepEqual(outcome, { status: null, replaced: false, log: "" });
});

test("A11-901: an unread first reading does not turn a successful run into an interrupted one", async () => {
  const outcome = await follow(["", RUNNING, ENDED], RECAP);
  assert.deepEqual(outcome, { status: 0, replaced: false, log: RECAP });
});

test("A11-901: a run replaced after an unread first reading is still seen as replaced", async () => {
  assert.equal((await follow(["", RUNNING, REPLACED])).replaced, true);
});

test("A11-901: an interrupted run is said before the trial file is asked for, so a control plane that stopped answering cannot hide it", async () => {
  const result = await observed(() => finishRun({ chosen: "deploy.yml", outcome: { status: null, replaced: false, log: "" }, limitFlag: undefined, trial: null, startedAt: STARTED },
    { exit, ssh: () => { process.stdout.write("<asked>"); return ""; } }));
  assert.ok(result.out.indexOf("INTERRUPTED") >= 0 && result.out.indexOf("INTERRUPTED") < result.out.indexOf("<asked>"), result.out);
  assert.equal(result.status, 7);
});

test("A11-901: an empty or non-numeric status is never read as 0", async () => {
  for (const state of [reading({ sub: "exited", status: "" }), reading({ sub: "exited", status: "[not set]" })]) {
    const outcome = await follow([RUNNING, state], RECAP);
    assert.equal(outcome.status, null);
    assert.equal((await finish(outcome)).status, 7);
  }
});

test("A11-901: status 0 with a recap prints completed; without one it exits 7", async () => {
  const done = await finish(await follow([RUNNING, ENDED], RECAP));
  assert.equal(done.status, 0);
  assert.match(done.out, /deploy\.yml completed; the PLAY RECAP above/);
  const cut = await finish(await follow([RUNNING, ENDED]));
  assert.equal(cut.status, 7);
  assert.match(cut.out, /status 0 but its journal holds no PLAY RECAP/);
  assert.doesNotMatch(cut.out, /completed/);
});

test("A11-901: the no-hosts refusal keeps exit 5, and a failed play keeps Ansible's status", async () => {
  assert.equal((await finish({ status: 0, replaced: false, log: "skipping: no hosts matched\n" })).status, 5);
  assert.equal((await finish({ status: 2, replaced: false, log: RECAP })).status, 2);
});

test("A11-901: a recap journald writes after the unit ended is still read", async () => {
  let reads = 0;
  let outcome: FollowOutcome | undefined;
  await observed(async () => {
    outcome = await followUnit(UNIT, 60_000, { wait: async () => { reads += 1; },
      ssh: (command) => (command.startsWith("journalctl") ? (reads > 0 ? RECAP : "") : ENDED) });
  });
  assert.match(outcome!.log, /PLAY RECAP/);
});

test("A11-901: an interrupted put-back keeps the box's trial record", async () => {
  const records = JSON.stringify([{ box: "a11y-worker-6", owner: "A11-860", release: "@a11ign/nvda-worker@0.19.0",
    code: "d1c98aa032198754", core: "7".repeat(40), startedAt: "2026-12-22T00:00:00Z" }]);
  const cut = await finish(await follow([RUNNING, STOPPING, REPLACED]), records);
  assert.equal(cut.status, 7);
  assert.deepEqual(cut.written, [], "nothing is written over the record");
  // The positive control: the same record IS cleared by a put-back that read the box back.
  const back = `ok: [a11y-worker-6] => { "msg": "a11y-worker-6 at abc serving aaaa (expected aaaa)" }\n${RECAP}`;
  const { written } = await finish(await follow([RUNNING, ENDED], back), records);
  assert.equal(written.filter((command) => command.includes("trials.json")).length, 1);
});

test("A11-901: an interrupted trial exits 7, not the partial trial's 6", async () => {
  const log = `${RECAP}a11y-worker-8 : ok=2 changed=0 unreachable=0 failed=1\n`;
  const trial = { staged: { package: "@a11ign/nvda-worker", version: "0.19.0", code: "d1c98aa032198754", core: "7".repeat(40) }, owner: "A11-732" };
  const end = (status: number | null) => observed(() => finishRun({ chosen: "deploy.yml", outcome: { status, replaced: false, log },
    limitFlag: "a11y-worker-6,a11y-worker-8", trial, startedAt: STARTED }, { exit, ssh: () => "" }));
  assert.equal((await end(2)).status, 6, "the positive control: this trial is partial");
  assert.equal((await end(null)).status, 7);
});

// ---- the put-back re-takes the drift record (A11-951) ------------------------------------------------------

const PUT_BACK = `PLAY [deploy] ***\nok: [a11y-worker-14] => { "msg": "a11y-worker-14 at abc serving aaaa (expected aaaa)" }\n`
  + "PLAY RECAP *********\na11y-worker-14 : ok=12 changed=3 unreachable=0 failed=0\n";
const TRIAL_OF_14 = JSON.stringify([{ box: "a11y-worker-14", owner: "A11-903", release: "@a11ign/nvda-worker@0.19.0",
  code: "7402cf4ac0a4e69f", core: "7".repeat(40), startedAt: "2026-12-23T03:00:00Z" }]);
const driftRecord = (checkedAt: string, boxes: string[]) => JSON.stringify({ checkedAt, differences: boxes.map((box) =>
  ({ box, field: "Worker code", has: "7402cf4ac0a4e69f", wants: "5936b67530156a24", carried: false, since: checkedAt })) });

/**
 * `finishRun` with the drift record in a directory: the remote command runs under a real `sh`, and a stand-in `systemctl` is the unit. It writes
 * `after` over the record and ends with `unitStatus`.
 */
async function putBack({ log = PUT_BACK, records = "", after = driftRecord("2999-01-01T00:00:00.000Z", []), unitStatus = 0, status = 0,
  chosen = "deploy.yml", trial = null as Parameters<typeof finishRun>[0]["trial"] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "put-back-"));
  const record = join(root, "fleet-drift.json");
  const before = driftRecord("2000-01-01T00:00:00.000Z", ["a11y-worker-14"]);
  writeFileSync(record, before);
  writeFileSync(join(root, "after.json"), after);
  writeFileSync(join(root, "systemctl"), `#!/bin/sh\ncp '${root}/after.json' '${record}'\nexit ${unitStatus}\n`);
  chmodSync(join(root, "systemctl"), 0o755);
  const asked: string[] = [];
  const ssh = (command: string) => {
    if (command.startsWith("if ")) return records;
    if (command.includes("trials.json")) { asked.push("write trials"); return ""; }
    asked.push("start the drift unit");
    return execFileSync("sh", ["-c", command.replaceAll("/root/control/runs", root)],
      { encoding: "utf8", stdio: "pipe", env: { ...process.env, PATH: `${root}:${process.env.PATH}` } });
  };
  try {
    const result = await observed(() => finishRun({ chosen, outcome: { status, replaced: false, log }, limitFlag: "a11y-worker-14", trial, startedAt: STARTED }, { exit, ssh }));
    return { ...result, asked, before, record: readFileSync(record, "utf8") };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("A11-951: the incident replayed: the put-back re-takes the record after the trial records are written, and the box is no longer refused", async () => {
  const { status, out, asked, before, record } = await putBack({ records: TRIAL_OF_14 });
  assert.equal(status, 0);
  assert.deepEqual(asked, ["write trials", "start the drift unit"]);
  assert.ok("a11y-worker-14" in driftFrom(before), "the control: the record from the trial refuses the box");
  assert.equal("a11y-worker-14" in driftFrom(record), false);
  assert.match(out, /a11y-worker-14 on the manifest/);
});

test("A11-951: a box with no trial record that the deploy read back also re-takes the record", async () => {
  assert.deepEqual((await putBack()).asked, ["start the drift unit"]);
});

test("A11-951: a trial deploy, another playbook, an interrupted run and a deploy that read no box back start nothing", async () => {
  const trial = { staged: { package: "@a11ign/nvda-worker", version: "0.19.0", code: "7402cf4ac0a4e69f", core: "7".repeat(40) }, owner: "A11-903" };
  for (const run of [{ trial }, { chosen: "sleep.yml" }, { log: PUT_BACK.split("PLAY RECAP")[0]! }, { log: RECAP }]) {
    assert.equal((await putBack(run)).asked.includes("start the drift unit"), false, JSON.stringify(run));
  }
});

test("A11-951: a failed deploy that read back one box of two re-takes the record and keeps Ansible's status", async () => {
  const log = `${PUT_BACK}a11y-worker-16 : ok=2 changed=0 unreachable=0 failed=1\n`;
  const { status, asked, out } = await putBack({ log, status: 2 });
  assert.equal(status, 2);
  assert.deepEqual(asked, ["start the drift unit"]);
  assert.match(out, /a11y-worker-14 on the manifest/);
});

test("A11-951: a unit that fails for old drift on another box still says the box put back is on the manifest", async () => {
  const { status, out } = await putBack({ unitStatus: 3, after: driftRecord("2999-01-01T00:00:00.000Z", ["a11y-worker-3"]) });
  assert.equal(status, 0);
  assert.match(out, /a11y-worker-14 on the manifest/);
});

test("A11-951: a record that could not be re-taken leaves the exit status alone", async () => {
  const { status, out } = await putBack({ after: "not JSON" });
  assert.equal(status, 0);
  assert.match(out, /NOT re-taken/);
  assert.match(out, /deploy\.yml completed/);
});

test("A11-951: an unreadable trial file still exits 1, after the drift record was re-taken", async () => {
  const { status, out, asked } = await putBack({ records: "{oops" });
  assert.equal(status, 1);
  assert.deepEqual(asked, ["start the drift unit"]);
  assert.ok(out.indexOf("drift record re-taken") >= 0 && out.indexOf("drift record re-taken") < out.indexOf("NOT clearing trial records"), out);
});

// ---- everything behind the gates ----------------------------------------------------------------------------

/**
 * `runBehindTheGates` for real: the early check, the follow and the finish are its own, and each write is a stand-in that logs.
 * `states` answers the state reads in order (the last repeats); the first is the early check's.
 */
async function gated(states: string[], { journal = RECAP, ships = true } = {}) {
  const steps: string[] = [];
  const queue = [...states];
  const moved = [{ name: "a11y-worker-3", movedTo: "192.0.2.99", pin: "192.0.2.3" }];
  const aim = { addresses: { "a11y-worker-3": "192.0.2.99" }, workers: ["a11y-worker-3"] };
  let started: Parameters<typeof startPlaybookUnit>[0] | undefined;
  let polls = 0;
  // A run over the whole fleet: the one that shares a unit with the run before it, and so asks first whether that unit is running.
  const result = await observed(() => runBehindTheGates({ chosen: "deploy.yml", ref: "HEAD", limitFlag: undefined, serialFlag: undefined,
    allowEdgeDowngrade: false, apply: false, displayMode: undefined, layerCommits: {}, moved, followBudgetMs: 60_000, trial: null }, {
    claim: () => ({ refusal: null, notice: null }),
    exit: (status) => { steps.push(`exit ${status}`); return exit(status); },
    // A follow these readings never end is a fault: fail at once rather than poll out the budget.
    wait: async () => { if (++polls > 20) throw new Error("the follow did not end"); },
    ssh: (command) => {
      if (command.startsWith("journalctl")) return journal;
      if (command.startsWith("if ")) return "";
      steps.push("read state");
      return queue.length > 1 ? queue.shift()! : queue[0]!;
    },
    writeIdentity: async () => { steps.push("identity"); return aim; },
    putPlaneOnRef: async () => { steps.push("checkout"); return ships; },
    startUnit: (call) => { steps.push("start"); started = call; return UNIT; },
    endLock: () => { steps.push("end lock"); },
  }));
  return { ...result, steps, started, aim };
}

test("A11-901: a play already running stops the run at its one read: no host key, checkout, start or lock end", async () => {
  const { status, steps } = await gated([RUNNING]);
  assert.equal(status, 2);
  assert.deepEqual(steps, ["read state", "exit 2"]);
});

test("A11-901: the order behind the gates, and the identified aim and follow budget reach the unit", async () => {
  const { status, steps, started, aim } = await gated([GONE, RUNNING, ENDED]);
  assert.equal(status, 0);
  assert.deepEqual(steps, ["read state", "identity", "checkout", "start", "read state", "read state", "end lock"]);
  assert.equal(started!.aim, aim);
});

test("A11-901: the lock is kept when another run holds the unit, and shortened after every other ending", async () => {
  const replaced = await gated([GONE, RUNNING, REPLACED]);
  assert.equal(replaced.status, 7);
  assert.equal(replaced.steps.includes("end lock"), false, "that play walks the fleet under this lock");
  for (const [end, expected] of [[reading({ active: "failed", sub: "failed", status: "2" }), 2], [GONE, 7]] as const) {
    const { status, steps } = await gated([GONE, RUNNING, end]);
    assert.equal(status, expected);
    assert.deepEqual(steps.slice(-2), ["end lock", `exit ${expected}`], "shortened BEFORE the exit");
  }
});

test("A11-901: a bootstrap play, run from here, starts and follows no unit", async () => {
  const { status, steps } = await gated([GONE], { ships: false });
  assert.equal(status, 0);
  assert.deepEqual(steps, ["read state", "identity", "checkout", "end lock"], "the claim made for it is ended");
});

test("A11-901: the in-progress rule and the verdict table", () => {
  assert.equal(isInProgress(parseUnitState(STOPPING)), true);
  assert.equal(isInProgress(parseUnitState(ENDED)), false);
  assert.deepEqual(followVerdict(FIRST, parseUnitState("")), { kind: "follow" }, "an unread reading decides nothing");
  assert.deepEqual(followVerdict(FIRST, parseUnitState(STOPPING)), { kind: "follow" });
  assert.deepEqual(followVerdict(FIRST, parseUnitState(ENDED)), { kind: "finished", status: 0 });
});

// ---- a dropped ssh (A11-1072) -------------------------------------------------------------------------------

const KEY_PATH = "/root/.ssh/a11y_pve_key";
/** What `execFileSync` throws when ssh loses the connection: the message holds the command line, the key's path with it. */
const dropped = () => Object.assign(new Error(`Command failed: ssh -i ${KEY_PATH} root@plane`),
  { status: 255, stderr: "Connection closed by 192.0.2.1 port 22\n" });

const isJournal = (command: string) => command.startsWith("journalctl");

/** `followUnit` with one reading per poll, where `drop` says which asks (counted per kind, from 1) lose the connection. */
async function droppedFollow(drop: (kind: "state" | "journal", ask: number) => boolean) {
  const queue = [RUNNING, RUNNING, ENDED];
  const asks = { state: 0, journal: 0 };
  const options: unknown[] = [];
  const commands: string[] = [];
  let outcome: FollowOutcome | undefined;
  let clock = 0;
  const result = await observed(async () => {
    outcome = await followUnit(UNIT, 60 * 60_000, { exit, now: () => clock, wait: async (ms) => { clock += ms; },
      advice: "  record it\n",
      ssh: (command, given) => {
        const kind = isJournal(command) ? "journal" : "state";
        options.push(given);
        commands.push(command);
        if (drop(kind, ++asks[kind])) throw dropped();
        if (kind === "journal") return RECAP;
        return queue.length > 1 ? queue.shift()! : queue[0]!;
      } });
  });
  return { ...result, outcome, asks, options, commands, clock };
}

test("A11-1072: a dropped first read, middle read, journal read or final journal read is asked again, and the play's status is reported", async () => {
  // Three journal reads in this run: two while the unit runs, then the last one.
  for (const [kind, at] of [["state", 1], ["state", 2], ["journal", 1], ["journal", 3]] as const) {
    const { status, outcome, out, asks } = await droppedFollow((asked, ask) => asked === kind && ask === at);
    assert.equal(status, 0, `${kind} ${at}: ${out}`);
    assert.deepEqual(outcome, { status: 0, replaced: false, log: RECAP }, `${kind} ${at}`);
    assert.equal(asks[kind], 4, `${kind} ${at}: the dropped ask and one more than an undropped run`);
  }
});

test("A11-1072: every follow read is captured, has a 60 s limit of its own, and asks the unit for its invocation", async () => {
  const { options, commands } = await droppedFollow(() => false);
  assert.deepEqual(options, Array(options.length).fill({ capture: true, timeoutMs: 60_000 }));
  assert.match(commands[0]!, /^systemctl show -p InvocationID -p ActiveState -p SubState -p ExecMainStatus /);
});

test("A11-1072: a follow that cannot read the control plane for its whole budget exits 4, and never says the play is STILL RUNNING", async () => {
  const { status, out, clock } = await droppedFollow((kind, ask) => kind === "state" && ask > 1);
  assert.equal(status, 4);
  assert.equal(clock, 60 * 60_000, "until the follow's own deadline");
  assert.match(out, /could not be read since 1970-01-01T00:00:05\.000Z\. The play was not stopped and may have finished/);
  assert.match(out, /systemctl status a11y-fleet-deploy'\n {2}record it/);
  assert.doesNotMatch(out, /STILL RUNNING/);
  assert.doesNotMatch(out, new RegExp(KEY_PATH));
});

test("A11-1072: a play read as running past the budget still says STILL RUNNING and exits 4", async () => {
  let clock = 0;
  const { status, out } = await observed(async () => {
    await followUnit(UNIT, 10_000, { exit, now: () => clock, wait: async (ms) => { clock += ms; }, ssh: (command) => (isJournal(command) ? "" : RUNNING) });
  });
  assert.equal(status, 4);
  assert.match(out, /is STILL RUNNING past its/);
  assert.match(out, new RegExp(`If it is hung, stop it with: pnpm run fleet:stop -e unit=${UNIT}\\n`));
});

/** `runBehindTheGates` for a put-back or a trial whose follow loses one read mid-play; returns what was written to the trial file. */
async function droppedRun({ trial = null as Parameters<typeof runBehindTheGates>[0]["trial"], unreachable = false, chosen = "deploy.yml" } = {}) {
  const written: string[] = [];
  // A run of named boxes has its own unit, so no read is made before its start; a play without one is read once first.
  const early = chosen === "deploy.yml" ? 0 : 1;
  const queue = [...(early ? [GONE] : []), RUNNING, ENDED];
  let started: Parameters<typeof startPlaybookUnit>[0] | undefined;
  let reads = 0;
  const back = `ok: [a11y-worker-6] => { "msg": "a11y-worker-6 at abc serving aaaa (expected aaaa)" }\n${RECAP}`;
  const result = await observed(() => runBehindTheGates({ chosen, ref: "HEAD", limitFlag: "a11y-worker-6", serialFlag: undefined,
    allowEdgeDowngrade: false, apply: false, displayMode: undefined, layerCommits: {}, moved: [], followBudgetMs: 600_000, trial }, {
    exit, wait: async () => {},
    ssh: (command) => {
      if (isJournal(command)) return back;
      if (command.includes("deploy-lease.ts")) return JSON.stringify({ taken: true, held: true, takenAt: 0 });
      if (command.startsWith("systemctl show --timestamp")) return "@0";
      if (command.startsWith("if ")) return TRIAL_OF_14.replace("a11y-worker-14", "a11y-worker-6");
      if (command.includes("trials.json")) { written.push(command); return ""; }
      if (command.startsWith("systemctl show")) {
        if (++reads === 2 + early || (unreachable && reads > 1 + early)) throw dropped();
        return queue.length > 1 ? queue.shift()! : queue[0]!;
      }
      return "";
    },
    writeIdentity: async () => ({ addresses: {}, workers: [] }),
    claim: () => ({ refusal: null, notice: null }),
    putPlaneOnRef: async () => true,
    startUnit: (call) => { started = call; return UNIT; },
    endLock: () => {},
  }));
  return { ...result, written, started };
}

test("A11-1072: the ticket's defect: a drop mid-play, the play ends with failed=0, and the trial records are cleared", async () => {
  const { status, out, written, started } = await droppedRun();
  assert.equal(status, 0, out);
  assert.equal(written.length, 1);
  assert.match(out, /trial put back: a11y-worker-6/);
  assert.ok(!Number.isNaN(Date.parse(started!.startedAt)));
});

test("A11-1072: the advice to record a put-back is given for a deploy without --trial, not for a trial", async () => {
  // The follow reads the real clock here, so it is stubbed for this test alone: each reading is a minute on.
  const real = Date.now;
  let clock = real();
  Date.now = () => (clock += 60_000);
  try {
    const trial = { staged: { package: "@a11ign/nvda-worker", version: "0.19.0", code: "d1c98aa032198754", core: "7".repeat(40) }, owner: "A11-732" };
    const plain = await droppedRun({ unreachable: true });
    assert.equal(plain.status, 4, plain.out);
    assert.match(plain.out, /record the put-back: pnpm run fleet:deploy -- --record-put-back/);
    const onTrial = await droppedRun({ unreachable: true, trial });
    assert.equal(onTrial.status, 4, onTrial.out);
    assert.doesNotMatch(onTrial.out, /--record-put-back/);
    const sleeping = await droppedRun({ unreachable: true, chosen: "sleep.yml" });
    assert.equal(sleeping.status, 4, sleeping.out);
    assert.doesNotMatch(sleeping.out, /--record-put-back/);
  } finally { Date.now = real; }
});

test("A11-1072: a deploy's description round-trips, and any other text is refused", () => {
  for (const mark of [{ trial: false, startedAt: STARTED }, { trial: true, startedAt: STARTED }]) {
    assert.deepEqual(parseDeployDescription(deployDescription(mark)), mark);
  }
  assert.equal(deployDescription({ trial: false, startedAt: STARTED }), `a11y-deploy:put-back:${STARTED}`);
  for (const text of ["", "/usr/bin/ansible-playbook deploy.yml", `a11y-deploy:other:${STARTED}`, `a11y-deploy:put-back:${STARTED} x`,
    `x a11y-deploy:put-back:${STARTED}`, "a11y-deploy:put-back:2026-12-28", "a11y-deploy:put-back:2026-99-99T00:00:00.000Z"]) {
    assert.equal(parseDeployDescription(text), null, text);
  }
});

test("A11-1072: a follow read that fails for any other reason is thrown, not waited out", async () => {
  const other = Object.assign(new Error("ssh"), { status: 1 });
  await assert.rejects(followUnit(UNIT, 60_000, { exit, wait: async () => {}, ssh: () => { throw other; } }), other);
});

/** A put-back whose records can never be read, on a clock only `wait` moves. */
async function unrecorded(status: number) {
  let clock = 0;
  const result = await observed(() => finishRun({ chosen: "deploy.yml", outcome: { status, replaced: false, log: RECAP }, limitFlag: undefined,
    trial: null, startedAt: STARTED }, { exit, now: () => clock, wait: async (ms) => { clock += ms; }, ssh: () => { throw dropped(); } }));
  return { ...result, clock };
}

test("A11-1072: records left unwritten exit 1 after 2 minutes on the run's clock, and a failed play is still named as failed", async () => {
  const failed = await unrecorded(2);
  assert.equal(failed.status, 1, failed.out);
  assert.equal(failed.clock, 120_000);
  assert.match(failed.out, /FAILED \(ansible exit 2\)/);
  const played = await unrecorded(0);
  assert.equal(played.status, 1);
  assert.doesNotMatch(played.out, /FAILED \(ansible|completed/);
});

test("A11-1072: the run's own wait reaches the put-back's retries", async () => {
  let waits = 0;
  let trialReads = 0;
  const result = await observed(() => runBehindTheGates({ chosen: "deploy.yml", ref: "HEAD", limitFlag: undefined, serialFlag: undefined,
    allowEdgeDowngrade: false, apply: false, displayMode: undefined, layerCommits: {}, moved: [], followBudgetMs: 60_000, trial: null }, {
    exit, wait: async () => { waits += 1; },
    ssh: (command) => {
      if (isJournal(command)) return RECAP;
      if (command.startsWith("if ")) {
        if (++trialReads === 1) throw dropped();
        return "";
      }
      return command.startsWith("systemctl show") ? ENDED : "";
    },
    writeIdentity: async () => ({ addresses: {}, workers: [] }),
    claim: () => ({ refusal: null, notice: null }),
    putPlaneOnRef: async () => true,
    startUnit: () => UNIT,
    endLock: () => {},
  }));
  assert.equal(trialReads, 2, result.out);
  assert.equal(waits, 2, "one before the last journal read, one before the trial file is asked again");
});

test("A11-1094: a deploy's description carries its boxes, one without them is still read, and a name that is no box is refused", () => {
  const mark = { trial: true, startedAt: "2026-12-28T12:00:00.000Z", boxes: ["a11y-worker-7", "a11y-worker-9"] };
  const text = deployDescription(mark);
  assert.equal(text, "a11y-deploy:trial:2026-12-28T12:00:00.000Z:a11y-worker-7,a11y-worker-9");
  assert.deepEqual(parseDeployDescription(text), mark);
  assert.deepEqual(parseDeployDescription("a11y-deploy:put-back:2026-12-28T12:00:00.000Z"), { trial: false, startedAt: mark.startedAt });
  assert.throws(() => deployDescription({ ...mark, boxes: ["w 1"] }), /not a box name/);
});

test("A11-1094: a box deploy's unit has a name of its own, and is told from every other play's", () => {
  assert.equal(boxDeployUnit("lz3k-41"), "a11y-fleet-deploy-lz3k-41");
  assert.throws(() => boxDeployUnit("x; reboot"), /not a run id/);
  for (const unit of ["a11y-fleet-deploy", "a11y-fleet-deploy.service", "a11y-fleet-deploy-lz3k-41.service"]) assert.equal(isDeployUnit(unit), true, unit);
  for (const unit of ["a11y-fleet-patch.service", "a11y-fleet-deployment.service", "x-a11y-fleet-deploy.service", "a11y-fleet-deploy.timer"]) {
    assert.equal(isDeployUnit(unit), false, unit);
  }
});
