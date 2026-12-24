/**
 * `ansible/freeze.yml`, THE DAILY PLAY: IT REFUSES TO RUN UNDER AN UPGRADE, FREEZES EVERY BOX THAT ANSWERS, AND NAMES THE ONES THAT DID NOT (A11-205).
 *
 * Two kinds of test, as `patch-playbook.test.ts` has:
 *   - BEHAVIOUR, through the real `ansible-playbook` over a SYNTHETIC inventory of local hosts carrying invented readings (it reaches no box): the closing play's
 *     record and verdict, and the guard that refuses while `fleet:patch` is running (a stand-in `systemctl` answers). It needs Ansible, which the control plane always
 *     has; where it is absent the tests say so by name rather than pass.
 *   - THE WHOLE PLAY, with the real `freeze.yml` and the real role `copilot.yml` and only the three Windows modules faked (A11-604): what a box that fails, or
 *     comes back with the Copilot apps, does to the record.
 *   - THE REAL ROLE FREEZE (A11-936), with `freeze.yml` and `freeze-attempt.yml` as shipped and `win_powershell` faked too, answering by task name: a lever
 *     Windows put back is frozen again, and one that never holds still fails the box.
 *   - STRUCTURE, read off the parsed playbook.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ANSIBLE = fileURLToPath(new URL("../../ansible/", import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Yaml = any;
const PLAYS: Yaml[] = JSON.parse(execFileSync("python3", ["-I", "-c",
  "import sys, json, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))", join(ANSIBLE, "freeze.yml")], { encoding: "utf8" }));

const HAVE_ANSIBLE = spawnSync("ansible-playbook", ["--version"], { encoding: "utf8" }).status === 0;
const NO_ANSIBLE = "ansible-playbook is not installed on this machine, so the play cannot be run (the control plane has it)";

/** A copy of the playbook where its `../runs` is a scratch directory, so the record it writes is read back and nothing real is touched. */
function scratch(): { dir: string; play: string; record: string } {
  const dir = mkdtempSync(join(tmpdir(), "freeze-play-"));
  mkdirSync(join(dir, "ansible"));
  mkdirSync(join(dir, "bin"));
  cpSync(join(ANSIBLE, "freeze.yml"), join(dir, "ansible", "freeze.yml"));
  cpSync(join(ANSIBLE, "tasks"), join(dir, "ansible", "tasks"), { recursive: true });
  writeFileSync(join(dir, "ansible", "ansible.cfg"), "[defaults]\nlocalhost_warning = False\n");
  return { dir, play: join(dir, "ansible", "freeze.yml"), record: join(dir, "runs", "fleet-freeze-last-run.json") };
}

/** An action plugin answering in place of a Windows module, from the host's own `fake_*` variables. */
function fakeModule(dir: string, collection: string, name: string, answer: string): void {
  fakePlugin(dir, collection, name, [
    "from ansible.plugins.action import ActionBase",
    "",
    "class ActionModule(ActionBase):",
    "    def run(self, tmp=None, task_vars=None):",
    `        return ${answer}`,
    "",
  ].join("\n"));
}

/** An action plugin of the given source, beside the empty module that lets its name resolve. */
function fakePlugin(dir: string, collection: string, name: string, source: string): void {
  const plugins = join(dir, "collections", "ansible_collections", ...collection.split("."), "plugins");
  for (const kind of ["action", "modules"]) mkdirSync(join(plugins, kind), { recursive: true });
  writeFileSync(join(plugins, "modules", `${name}.py`), "");
  writeFileSync(join(plugins, "action", `${name}.py`), source);
}

/** The role the play includes: the REAL `copilot.yml`, and a stand-in freeze that fails on a box told to. Every Windows module is faked. */
function layRole(dir: string): void {
  const tasks = join(dir, "ansible", "roles", "worker", "tasks");
  mkdirSync(tasks, { recursive: true });
  cpSync(join(ANSIBLE, "roles", "worker", "tasks", "copilot.yml"), join(tasks, "copilot.yml"));
  writeFileSync(join(tasks, "freeze.yml"), JSON.stringify([
    { name: "A lever is refused", "ansible.builtin.fail": { msg: "freeze did not hold" }, when: "fake_freeze_fails | default(false)" },
    { name: "Frozen", "ansible.builtin.set_fact": { worker_freeze_done: true, worker_freeze_put_back: [] } },
  ]));
  fakeModule(dir, "ansible.windows", "win_ping", "{'unreachable': True, 'msg': 'no route'} if task_vars.get('fake_off') else {'ping': 'pong'}");
  fakeModule(dir, "ansible.windows", "win_regedit",
    "{'unreachable': True, 'msg': 'lost'} if self._task.args['path'].startswith(task_vars.get('fake_lost_write', '-')) else {'changed': False}");
  fakeModule(dir, "a11y.worker", "a11y_copilot", "dict(task_vars.get('fake_eviction', {'changed': False, 'found': []}))");
}

/** The whole play on local hosts. `ansible_become: false` outranks the role's `become: true`, so nothing asks this machine for root. */
function runWholePlay(hosts: Record<string, Record<string, unknown>>) {
  const local = Object.fromEntries(Object.entries(hosts).map(([name, vars]) => [name, { ansible_become: false, ...vars }]));
  return run({ hosts: local, systemctl: "dead", lay: layRole });
}

function run(options: { hosts: Record<string, Record<string, unknown>>; tags?: string; systemctl?: string; lay?: (dir: string) => void; playbook?: string }): { status: number | null; out: string; record: Yaml | null } {
  const { dir, play, record } = scratch();
  options.lay?.(dir);
  const inventory = join(dir, "inventory.json");
  writeFileSync(inventory, JSON.stringify({ a11y_workers: { hosts: Object.fromEntries(Object.entries(options.hosts).map(([name, vars]) => [name, { ansible_connection: "local", ...vars }])) } }));
  if (options.systemctl !== undefined) {
    writeFileSync(join(dir, "bin", "systemctl"), `#!/bin/sh\necho ${options.systemctl}\n`);
    chmodSync(join(dir, "bin", "systemctl"), 0o755);
  }
  const result = spawnSync("ansible-playbook", ["-i", inventory, options.playbook === undefined ? play : join(dir, "ansible", options.playbook), ...(options.tags === undefined ? [] : ["--tags", options.tags])], {
    cwd: join(dir, "ansible"), encoding: "utf8",
    env: { ...process.env, ANSIBLE_CONFIG: join(dir, "ansible", "ansible.cfg"), ANSIBLE_COLLECTIONS_PATH: join(dir, "collections"), ANSIBLE_NOCOLOR: "1",
      PATH: `${join(dir, "bin")}:${process.env.PATH}` } });
  return { status: result.status, out: `${result.stdout}\n${result.stderr}`, record: readRecord(record) };
}

/** The record the closing play wrote, or null when it wrote none. */
function readRecord(path: string): Yaml | null {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

const FROZEN = { freeze_ping: { ping: "pong" }, worker_freeze_done: true, worker_freeze_put_back: [], worker_copilot_held: true, worker_copilot_removed: [] };

test("the closing play passes and records a clean day: every box answered, froze, and had nothing to put back", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record } = run({ tags: "freeze_verdict", hosts: { "a11y-worker-2": FROZEN, "a11y-worker-3": FROZEN } });
  assert.equal(status, 0, out);
  assert.deepEqual(record?.frozen, ["a11y-worker-2", "a11y-worker-3"]);
  assert.deepEqual(record?.putBack, {});
  assert.deepEqual(record?.unreachable, []);
  assert.deepEqual(record?.failed, []);
});

test("the closing play FAILS and names the box that was not reached and the box that did not hold, and records what was put back", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const hosts = {
    "a11y-worker-2": FROZEN,
    "a11y-worker-3": { freeze_ping: { unreachable: true, msg: "no route" } },
    "a11y-worker-4": { ...FROZEN, worker_freeze_put_back: ["wuauserv Start=4"] },
    "a11y-worker-5": { freeze_ping: { ping: "pong" } },
  };
  const { status, out, record } = run({ tags: "freeze_verdict", hosts });
  assert.notEqual(status, 0, out);
  assert.deepEqual(record?.unreachable, ["a11y-worker-3"], "a box that was off is named, so the daily run wakes it");
  assert.deepEqual(record?.putBack, { "a11y-worker-4": ["wuauserv Start=4"] }, "the lever that had come back, by box");
  assert.deepEqual(record?.failed, ["a11y-worker-5"], "reached, but the freeze never reached its last task");
  assert.deepEqual(record?.frozen, ["a11y-worker-2", "a11y-worker-4"]);
  assert.match(out, /a11y-worker-3/);
  // Each cause alone fails the run (the negative control is the clean day above).
  for (const only of [{ "a11y-worker-2": hosts["a11y-worker-3"] }, { "a11y-worker-2": hosts["a11y-worker-5"] }]) {
    assert.notEqual(run({ tags: "freeze_verdict", hosts: only }).status, 0, JSON.stringify(only));
  }
});

test("A11-835: a put-back that held passes, and is in the record", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record } = run({ tags: "freeze_verdict", hosts: { "a11y-worker-2": { ...FROZEN, worker_freeze_put_back: ["wuauserv Start=4"] } } });
  assert.equal(status, 0, out);
  assert.deepEqual([record?.putBack, record?.frozen], [{ "a11y-worker-2": ["wuauserv Start=4"] }, ["a11y-worker-2"]]);
});

test("A11-835: a parked box that is silent is listed as parked and passes; one that answers is frozen like any other, and fails like any other", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const a11y_parked = "2026-12-22: kept off on purpose";
  const silent = { freeze_ping: { unreachable: true, msg: "no route" } };
  const { status, out, record } = run({ tags: "freeze_verdict", hosts: { "a11y-worker-2": { ...silent, a11y_parked }, "a11y-worker-3": { ...FROZEN, a11y_parked }, "a11y-worker-6": FROZEN } });
  assert.equal(status, 0, out);
  assert.deepEqual([record?.parked, record?.unreachable, record?.frozen], [["a11y-worker-2"], [], ["a11y-worker-3", "a11y-worker-6"]]);
  assert.notEqual(run({ tags: "freeze_verdict", hosts: { "a11y-worker-2": { freeze_ping: { ping: "pong" }, a11y_parked } } }).status, 0, "it answered and did not hold");
  assert.notEqual(run({ tags: "freeze_verdict", hosts: { "a11y-worker-2": { ...silent, a11y_parked }, "a11y-worker-6": silent } }).status, 0, "control: a silent box that is not parked");
});

test("a box with no ping result at all was not asked, so it is not counted frozen", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, record } = run({ tags: "freeze_verdict", hosts: { "a11y-worker-2": FROZEN, "a11y-worker-3": { worker_freeze_done: true, worker_freeze_put_back: [] } } });
  assert.notEqual(status, 0);
  assert.deepEqual(record?.unreachable, ["a11y-worker-3"]);
});

test("A11-835: a removed Copilot app is a put-back that passes, and the box is frozen", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const removed = run({ tags: "freeze_verdict", hosts: { "a11y-worker-2": { ...FROZEN, worker_copilot_removed: ["appx:Microsoft.Copilot_x"] } } });
  assert.equal(removed.status, 0, removed.out);
  assert.deepEqual(removed.record?.putBack, { "a11y-worker-2": ["Copilot app removed: appx:Microsoft.Copilot_x"] });
  assert.deepEqual(removed.record?.frozen, ["a11y-worker-2"]);
});

test("a box whose eviction did not hold is not frozen, and keeps what its freeze put back", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const kept = run({ tags: "freeze_verdict", hosts: { "a11y-worker-2": { ...FROZEN, worker_freeze_put_back: ["wuauserv Start=4"], worker_copilot_held: false } } });
  assert.notEqual(kept.status, 0, kept.out);
  assert.deepEqual(kept.record?.failed, ["a11y-worker-2"]);
  assert.deepEqual(kept.record?.frozen, []);
  assert.deepEqual(kept.record?.putBack, { "a11y-worker-2": ["wuauserv Start=4"] });
});

const APP = "appx:Microsoft.Copilot_x";
const CAME_BACK = { fake_eviction: { changed: true, found: [APP] } };

test("the whole play: a box that comes back with the apps is evicted and named, a clean one is not, and an off one is only unreached", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record } = runWholePlay({ "a11y-worker-2": {}, "a11y-worker-3": CAME_BACK, "a11y-worker-4": { fake_off: true } });
  assert.notEqual(status, 0, out);
  assert.deepEqual(record?.putBack, { "a11y-worker-3": [`Copilot app removed: ${APP}`] }, out);
  assert.deepEqual(record?.frozen, ["a11y-worker-2", "a11y-worker-3"]);
  assert.deepEqual(record?.unreachable, ["a11y-worker-4"]);
  assert.deepEqual(record?.failed, []);
  const clean = runWholePlay({ "a11y-worker-2": {} });
  assert.equal(clean.status, 0, clean.out);
  assert.deepEqual(clean.record?.frozen, ["a11y-worker-2"]);
});

test("the whole play: an eviction that fails, or loses its box, on EVERY box still writes the record, and claims nothing removed", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record } = runWholePlay({
    "a11y-worker-2": { fake_eviction: { failed: true, changed: true, found: [APP], msg: "still present after removal" } },
    "a11y-worker-3": { fake_eviction: { unreachable: true, msg: "connection lost" } },
  });
  assert.notEqual(status, 0, out);
  assert.deepEqual(record?.failed, ["a11y-worker-2", "a11y-worker-3"], out);
  assert.deepEqual(record?.frozen, []);
  assert.deepEqual(record?.putBack, {});
});

test("the whole play: a box whose freeze fails is still evicted and named, and EVERY box failing still writes the record", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record } = runWholePlay({
    "a11y-worker-2": { fake_freeze_fails: true },
    "a11y-worker-3": { fake_freeze_fails: true, ...CAME_BACK },
  });
  assert.notEqual(status, 0, out);
  assert.deepEqual(record?.failed, ["a11y-worker-2", "a11y-worker-3"], out);
  assert.deepEqual(record?.putBack, { "a11y-worker-3": [`Copilot app removed: ${APP}`] });
  assert.deepEqual(record?.frozen, []);
});

test("the whole play: a box that loses its connection during a Copilot policy write is not counted frozen", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record } = runWholePlay({ "a11y-worker-2": { fake_lost_write: "HKLM:" }, "a11y-worker-3": { fake_lost_write: "HKCU:" } });
  assert.notEqual(status, 0, out);
  assert.deepEqual(record?.failed, ["a11y-worker-2", "a11y-worker-3"], out);
  assert.deepEqual(record?.frozen, []);
});

/** `win_powershell` as the role's freeze calls it. The read-back answers from the host's `fake_read_backs`, one for each call, the last one repeating. */
const FAKE_POWERSHELL = [
  "from ansible.plugins.action import ActionBase",
  "import os",
  "",
  "class ActionModule(ActionBase):",
  "    def run(self, tmp=None, task_vars=None):",
  "        calls = os.path.join(os.path.dirname(__file__), 'read-backs-' + task_vars['inventory_hostname'])",
  "        done = len(open(calls).read()) if os.path.exists(calls) else 0",
  "        answers = task_vars.get('fake_read_backs', ['held'])",
  "        name = self._task.name",
  "        if done == 0 and name.startswith('Windows Update, the Store') and task_vars.get('fake_lose_first_write'):",
  "            return {'unreachable': True, 'msg': 'lost'}",
  "        if name.startswith('Services are frozen'):",
  "            put_back = done > 0 and answers[min(done, len(answers)) - 1] == 'wrong'",
  "            return {'changed': put_back, 'result': {'refused': []}, 'output': ['wuauserv Start=4', 'wuauserv stopped'] if put_back else []}",
  "        if not name.startswith('Refuse to call this box frozen'):",
  "            return {'changed': False, 'result': {'refused': []}, 'output': []}",
  "        open(calls, 'a').write('.')",
  "        answer = answers[min(done, len(answers) - 1)]",
  "        if answer == 'lost':",
  "            return {'unreachable': True, 'msg': 'lost'}",
  "        if answer == 'throws':",
  "            return {'failed': True, 'msg': 'the script threw', 'result': {}, 'output': []}",
  "        if answer == 'wrong':",
  "            return {'failed': True, 'changed': False, 'result': {'wrong': ['service wuauserv is Running']}, 'output': ['freeze did not hold: service wuauserv is Running, wanted Stopped']}",
  "        return {'changed': False, 'result': {'wrong': []}, 'output': ['frozen: every lever']}",
  "",
].join("\n");

/** The REAL role freeze in place of the stand-in: its two task files, the role's defaults and the manifest they read. */
function layRealFreeze(dir: string): void {
  layRole(dir);
  const role = join(ANSIBLE, "roles", "worker");
  for (const file of ["freeze.yml", "freeze-attempt.yml"]) cpSync(join(role, "tasks", file), join(dir, "ansible", "roles", "worker", "tasks", file));
  cpSync(join(role, "defaults"), join(dir, "ansible", "roles", "worker", "defaults"), { recursive: true });
  cpSync(join(ANSIBLE, "..", "deploy-pins.json"), join(dir, "deploy-pins.json"));
  fakePlugin(dir, "ansible.windows", "win_powershell", FAKE_POWERSHELL);
}

/** How many times each box's levers were read back, in the last run laid in `dir`. */
function readBacks(dir: string, hosts: string[]): number[] {
  const action = join(dir, "collections", "ansible_collections", "ansible", "windows", "plugins", "action");
  return hosts.map((host) => readFileSync(join(action, `read-backs-${host}`), "utf8").length);
}

/** The whole daily play with the real role freeze, on hosts that each say what their read-backs find. */
function runRealFreeze(readBacksByHost: Record<string, string[]>, extraVars: Record<string, Record<string, unknown>> = {}) {
  let dir = "";
  const hosts = Object.fromEntries(Object.entries(readBacksByHost).map(([name, fake_read_backs]) => [name, { ansible_become: false, fake_read_backs, ...extraVars[name] }]));
  const result = run({ hosts, systemctl: "dead", lay: (laid) => { dir = laid; layRealFreeze(laid); } });
  return { ...result, counts: readBacks(dir, Object.keys(hosts)) };
}

const PUT_BACK = ["wuauserv Start=4", "wuauserv stopped"];

test("A11-936, the role's freeze: held first time is read once and nothing is put back; put back once or twice and then held passes, and is said and recorded", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record, counts } = runRealFreeze({ "a11y-worker-2": ["held"], "a11y-worker-3": ["wrong", "held"], "a11y-worker-4": ["wrong", "wrong", "held"] });
  assert.equal(status, 0, out);
  assert.deepEqual(counts, [1, 2, 3], out);
  assert.deepEqual(record?.frozen, ["a11y-worker-2", "a11y-worker-3", "a11y-worker-4"]);
  assert.deepEqual(record?.putBack, { "a11y-worker-3": PUT_BACK, "a11y-worker-4": PUT_BACK }, out);
  assert.deepEqual(record?.failed, []);
  assert.match(out, /a11y-worker-3: attempt 1 of 3: freeze did not hold: service wuauserv is Running, wanted Stopped\. Freezing this box again\./);
  assert.match(out, /a11y-worker-4: attempt 2 of 3: /);
  assert.doesNotMatch(out, /a11y-worker-2: attempt/);
});

test("A11-936, the role's freeze: a lever that never holds fails the box after the third read-back, with the read-back's message", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record, counts } = runRealFreeze({ "a11y-worker-2": ["wrong"] });
  assert.notEqual(status, 0, out);
  assert.deepEqual(counts, [3], out);
  assert.match(out, /fatal: \[a11y-worker-2\]: FAILED![^\n]*freeze did not hold: service wuauserv is Running, wanted Stopped/);
  assert.deepEqual([record?.failed, record?.frozen], [["a11y-worker-2"], []]);
});

test("A11-936, the role's freeze: a read-back script that fails and lists no lever is not tried again", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record, counts } = runRealFreeze({ "a11y-worker-2": ["throws", "held"] });
  assert.notEqual(status, 0, out);
  assert.deepEqual(counts, [1], out);
  assert.deepEqual([record?.failed, record?.frozen], [["a11y-worker-2"], []]);
});

test("A11-936, the role's freeze: a read-back that lost its connection says nothing; after a put-back the next attempt decides", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { out, record, counts } = runRealFreeze({ "a11y-worker-2": ["lost"], "a11y-worker-3": ["wrong", "lost", "held"] });
  assert.deepEqual(counts, [1, 3], out);
  assert.deepEqual(record?.failed, ["a11y-worker-2"], out);
  assert.deepEqual(record?.frozen, ["a11y-worker-3"]);
});

test("A11-936, the role's freeze: a wrong lever is frozen again even when a write of that attempt lost its connection", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, record, counts } = runRealFreeze({ "a11y-worker-2": ["wrong", "held"] }, { "a11y-worker-2": { fake_lose_first_write: true } });
  assert.deepEqual(counts, [2], out);
  assert.equal(status, 0, out);
  assert.deepEqual(record?.frozen, ["a11y-worker-2"]);
});

/** `patch.yml`'s shape (A11-830): the role's freeze included under a play that fails fast, with `any_errors_fatal: false` applied to its tasks. */
const BATCH_PLAY = [{ hosts: "a11y_workers", gather_facts: false, any_errors_fatal: true, tasks: [
  { "ansible.builtin.include_role": { name: "worker", tasks_from: "freeze.yml", apply: { any_errors_fatal: false } } },
] }];

test("A11-936, the role's freeze in an `any_errors_fatal` batch: a box that never holds fails, and the others finish their retries", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  let dir = "";
  const readBacksByHost = { "a11y-worker-2": ["wrong"], "a11y-worker-3": ["wrong", "wrong", "held"] };
  const hosts = Object.fromEntries(Object.entries(readBacksByHost).map(([name, fake_read_backs]) => [name, { ansible_become: false, fake_read_backs }]));
  const { status, out } = run({ hosts, playbook: "batch.yml", lay: (laid) => {
    dir = laid;
    layRealFreeze(laid);
    writeFileSync(join(laid, "ansible", "batch.yml"), JSON.stringify(BATCH_PLAY));
  } });
  assert.notEqual(status, 0, out);
  assert.deepEqual(readBacks(dir, Object.keys(hosts)), [3, 3], out);
  assert.match(out, /a11y-worker-3:\s+2 lever\(s\) changed this run\./);
});

test("a box that is off does not end the run for the rest, and the closing play is a play of its own", () => {
  assert.equal(PLAYS[1].ignore_unreachable, true);
  assert.deepEqual(PLAYS[2].tags, ["freeze_verdict"]);
});

test("nothing that must run is on `hosts: localhost`: on the control plane that matches NOTHING (measured on the first live run, 2026-10-24: \"skipping: no hosts matched\")", () => {
  // The zero-host guard play stays on localhost as every playbook keeps it, and is inert there. The patch-running guard and the closing record would be too, so they are
  // on the workers, run once, and delegated to the control plane for what must happen there.
  const onLocalhost = PLAYS.filter((play: Yaml) => play.hosts === "localhost");
  assert.equal(onLocalhost.length, 1, "only the zero-host guard play is on localhost");
  assert.equal(onLocalhost[0].name, "The workers must be in the inventory");
  const closing = PLAYS[2];
  assert.equal(closing.hosts, "a11y_workers");
  assert.equal(closing.run_once, true);
  for (const task of closing.tasks.filter((candidate: Yaml) => "ansible.builtin.file" in candidate || "ansible.builtin.copy" in candidate)) {
    assert.equal(task.delegate_to, "localhost", `${task.name} writes on the control plane`);
  }
  const guards = PLAYS[1].tasks.filter((task: Yaml) => (task.tags ?? []).includes("freeze_guard"));
  assert.equal(guards.length, 2);
  for (const task of guards) {
    assert.equal(task.run_once, true);
    assert.equal(task.delegate_to, "localhost");
  }
});

test("the play refuses to run while the deliberate upgrade is running, and not after it finished (the unit stays `active (exited)` for ever)", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const hosts = { "a11y-worker-2": FROZEN };
  for (const running of ["running", "start", "start-pre"]) {
    const refused = run({ tags: "freeze_guard", hosts, systemctl: running });
    assert.notEqual(refused.status, 0, `${running}: ${refused.out}`);
    assert.match(refused.out, /deliberate upgrade has lifted the Windows levers/);
  }
  for (const finished of ["exited", "dead", "failed", ""]) {
    assert.equal(run({ tags: "freeze_guard", hosts, systemctl: finished }).status, 0, `SubState '${finished}' must not refuse`);
  }
});
