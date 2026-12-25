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
import { followVerdict, isInProgress, parseUnitState } from "./fleet-play-unit.ts";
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
    allowEdgeDowngrade: false, apply: false, displayMode: undefined, layerCommits: {}, aim: { addresses: {}, workers: [] }, followBudgetMs: 1000 },
  { ssh, takeLock: () => {}, declaredCore: () => "7".repeat(40), endLock: (chosen) => { shortened.push(chosen); }, exit }));
  return { ...result, shortened };
}

const stopsAndStarts = (calls: string[]) => calls.filter((call) => !call.startsWith("systemctl show"));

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

const RECAP = "PLAY RECAP *********\na11y-worker-6 : ok=12 changed=3 unreachable=0 failed=0\n";

/** `finishRun` with the trial file as the control plane holds it, returning what it wrote there too. */
async function finish(outcome: FollowOutcome, records = "") {
  const written: string[] = [];
  const result = await observed(() => finishRun({ chosen: "deploy.yml", outcome, limitFlag: "a11y-worker-6", trial: null },
    { exit, ssh: (command) => { if (command.startsWith("if ")) return records; written.push(command); return ""; } }));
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
  const result = await observed(() => finishRun({ chosen: "deploy.yml", outcome: { status: null, replaced: false, log: "" }, limitFlag: undefined, trial: null },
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
    limitFlag: "a11y-worker-6,a11y-worker-8", trial }, { exit, ssh: () => "" }));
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
    const result = await observed(() => finishRun({ chosen, outcome: { status, replaced: false, log }, limitFlag: "a11y-worker-14", trial }, { exit, ssh }));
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
  const result = await observed(() => runBehindTheGates({ chosen: "deploy.yml", ref: "HEAD", limitFlag: "a11y-worker-3", serialFlag: undefined,
    allowEdgeDowngrade: false, apply: false, displayMode: undefined, layerCommits: {}, moved, followBudgetMs: 60_000, trial: null }, {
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
  assert.equal(started!.followBudgetMs, 60_000);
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
  assert.deepEqual(steps, ["read state", "identity", "checkout"]);
});

test("A11-901: the in-progress rule and the verdict table", () => {
  assert.equal(isInProgress(parseUnitState(STOPPING)), true);
  assert.equal(isInProgress(parseUnitState(ENDED)), false);
  assert.deepEqual(followVerdict(FIRST, parseUnitState("")), { kind: "follow" }, "an unread reading decides nothing");
  assert.deepEqual(followVerdict(FIRST, parseUnitState(STOPPING)), { kind: "follow" });
  assert.deepEqual(followVerdict(FIRST, parseUnitState(ENDED)), { kind: "finished", status: 0 });
});
