/**
 * THE CONTROL PLANE'S UPLOAD DOORS ARE CLOSED WITHOUT DELETING ANYTHING OR KILLING AN UNKNOWN PROGRAM (A11-826).
 *
 * The scripts are taken out of `ansible/close-upload-services.yml` with `python3 -I`, as `nvda-relay-listener.test.ts` does, and RUN: the one that names what holds
 * 8100 against a fake `ss` and process table, and the outside probe against real loopback ports. The whole play also runs, against a fake control plane, to show
 * that nothing on it is deleted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const PLAY_PATH = fileURLToPath(new URL("../ansible/close-upload-services.yml", import.meta.url));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = Record<string, any>;
const PLAYS: Node[] = JSON.parse(execFileSync("python3", ["-I", "-c",
  "import sys, json, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))", PLAY_PATH], { encoding: "utf8" }));

/** Every task, with those inside a block. */
function flatten(tasks: Node[]): Node[] {
  return tasks.flatMap((task) => (task.block ? [task, ...flatten(task.block)] : [task]));
}
const TASKS = PLAYS.flatMap((play) => flatten(play.tasks));
function taskNamed(name: string): Node {
  const found = TASKS.find((task) => task.name === name);
  assert.ok(found, `the play has no task named "${name}"`);
  return found;
}

const IDENTIFY = String(taskNamed("Identify what holds 8100, before anything is stopped")["ansible.builtin.shell"].cmd);

/** The identification script with `ss` answering `listeners` and a process table holding `processes` (pid to argument vector). */
function identify(listeners: string, processes: Record<number, string[]>, ssStatus = 0) {
  const root = mkdtempSync(join(tmpdir(), "close-upload-"));
  try {
    writeFileSync(join(root, "ss"), `#!/bin/sh\n[ "$1 $2" = "-Hltnp sport = :8100" ] || exit 9\nprintf '%s' '${listeners}'\nexit ${ssStatus}\n`);
    chmodSync(join(root, "ss"), 0o755);
    for (const [pid, argv] of Object.entries(processes)) {
      mkdirSync(join(root, pid));
      writeFileSync(join(root, pid, "cmdline"), argv.map((argument) => `${argument}\0`).join(""));
    }
    const run = spawnSync("/bin/bash", ["-c", IDENTIFY], { encoding: "utf8", env: { PATH: `${root}:${process.env.PATH}`, PROC_ROOT: root } });
    return { status: run.status, pids: run.stdout.trim(), said: run.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const listener = (...pids: number[]) => `LISTEN 0 5 0.0.0.0:8100 0.0.0.0:* users:(${pids.map((pid) => `("python3",pid=${pid},fd=3)`).join(",")})\n`;
const UPLOAD = ["python3", "/root/upload.py"];

test("the upload server's command line gives its PID", () => {
  const result = identify(listener(13361), { 13361: UPLOAD });
  assert.deepEqual([result.status, result.pids], [0, "13361"], result.said);
});

test("nothing on 8100 gives none, and passes", () => {
  const result = identify("", {});
  assert.deepEqual([result.status, result.pids], [0, ""], result.said);
});

test("any other command line is refused by name and gives no PID, also beside the upload server", () => {
  for (const other of [["python3", "-m", "http.server", "8100"], ["python3", "/root/upload.py", "--debug"], ["python3", "/tmp/upload.py"], ["python3 /root/upload.py"]]) {
    const result = identify(listener(13361, 500), { 13361: UPLOAD, 500: other });
    assert.notEqual(result.status, 0, other.join(" "));
    assert.equal(result.pids, "", other.join(" "));
    assert.ok(result.said.includes(`pid 500, '${other.join(" ")}'`), result.said);
  }
});

test("a listener with no process named, and a failing ss, are refused rather than read as nothing", () => {
  assert.notEqual(identify("LISTEN 0 5 0.0.0.0:8100 0.0.0.0:*\n", {}).status, 0);
  assert.notEqual(identify("", {}, 1).status, 0);
});

const PROBE = String(PLAYS[1]!.vars.outside_probe);
const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

test("the outside probe says which ports accept a connection and what the kept server answers", async () => {
  const open = createServer((socket) => socket.end());
  const gone = createServer();
  const web = createHttpServer((_request, response) => response.end("ok"));
  const [openPort, closedPort, webPort] = [await listen(open), await listen(gone), await listen(web)];
  await new Promise((resolve) => gone.close(resolve));
  try {
    const { stdout } = await promisify(execFile)("python3", ["-I", "-c", PROBE, "127.0.0.1", String(webPort), String(openPort), String(closedPort)]);
    assert.deepEqual(stdout.trim().split("\n"), [`${openPort} open`, `${closedPort} closed`, `${webPort} HTTP 200`]);
  } finally {
    open.close();
    web.close();
  }
});

test("the only remote group is the control plane, and nothing is delegated anywhere but here", () => {
  assert.deepEqual(PLAYS.map((play) => play.hosts), ["localhost", "a11y_control"]);
  assert.deepEqual([...new Set(TASKS.map((task) => task.delegate_to).filter(Boolean))], ["localhost"]);
});

test("8099's service is only ever read: `systemctl show`, never stopped, started or restarted", () => {
  const naming = TASKS.filter((task) => !task.block && JSON.stringify(task).includes("a11y-bootstrap") && !task["ansible.builtin.assert"]);
  assert.equal(naming.length, 2, "positive control: the two reads of its MainPID are found");
  for (const task of naming) assert.deepEqual(task["ansible.builtin.command"].argv.slice(0, 2), ["systemctl", "show"], task.name);
});

test("Samba is stopped AND disabled, all three units, and 8100 is signalled with TERM only", () => {
  const samba = taskNamed("Stop and disable Samba");
  assert.deepEqual(samba["ansible.builtin.systemd"], { name: "{{ item }}", state: "stopped", enabled: false });
  assert.deepEqual(PLAYS[1]!.vars.samba_units, ["smbd", "nmbd", "samba-ad-dc"]);
  assert.match(taskNamed("Stop the upload server")["ansible.builtin.command"].argv, /\['kill', '-TERM'\]/);
  assert.doesNotMatch(JSON.stringify(TASKS), /SIGKILL|-KILL|kill -9/);
});

test("check mode changes nothing and judges nothing: the signal, the wait and the read-back are all skipped", () => {
  for (const name of ["Stop the upload server", "Wait for 8100 to close", "Read the state back"]) {
    assert.match(taskNamed(name).when, /not ansible_check_mode/, name);
  }
});

const NO_ANSIBLE = spawnSync("ansible-playbook", ["--version"]).status === 0 ? false : "ansible-playbook is not installed on this machine, so the verdict cannot be run";
const KEPT = ["/etc/samba/smb.conf", "/root/upload.py", "/srv/upload/probe.txt", "/tmp/uploads/test.txt"];
const present = (files: string[]) => ({ results: KEPT.map((item) => ({ item, stat: { exists: files.includes(item) } })) });
const lines = (...stdout: string[]) => ({ stdout_lines: stdout });

/** What the play registers on a control plane that is as promised. */
const CLOSED = {
  tcp_listeners: lines(), udp_sockets: lines(),
  samba_active: lines("inactive", "inactive", "inactive"), samba_enabled: lines("disabled", "disabled", "disabled"),
  outside: lines("139 closed", "445 closed", "8100 closed", "8099 HTTP 200"),
  bootstrap_http: { status: 200 }, bootstrap_before: { stdout: "24051" }, bootstrap_after: { stdout: "24051" },
  files_before: present(KEPT), files_after: present(KEPT), samba_package: { stdout: "installed" },
};

/** The play's own two judging tasks, run by ansible on this machine over these registered results. */
function judge(registered: Record<string, unknown>): { passed: boolean; said: string } {
  const root = mkdtempSync(join(tmpdir(), "close-upload-verdict-"));
  try {
    const tasks = [taskNamed("Collect the read-back"), taskNamed("The ports are closed, 8099 was left alone and nothing was deleted")];
    const play = [{ hosts: "localhost", gather_facts: false, vars: { ...PLAYS[1]!.vars, ...registered }, tasks }];
    writeFileSync(join(root, "verdict.yml"), JSON.stringify(play));
    const run = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", join(root, "verdict.yml")], { cwd: root, encoding: "utf8" });
    return { passed: run.status === 0, said: `${run.stdout}${run.stderr}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the verdict passes the promised state, also after a reboot has cleared /tmp", { skip: NO_ANSIBLE }, () => {
  const rebooted = present(KEPT.filter((file) => !file.startsWith("/tmp/")));
  for (const registered of [CLOSED, { ...CLOSED, files_before: rebooted, files_after: rebooted }]) {
    const verdict = judge(registered);
    assert.equal(verdict.passed, true, verdict.said);
  }
});

test("the verdict fails on any one difference", { skip: NO_ANSIBLE }, () => {
  const differences = {
    tcp_listeners: lines("LISTEN 0 5 0.0.0.0:8100 0.0.0.0:*"),
    udp_sockets: lines("UNCONN 0 0 0.0.0.0:137 0.0.0.0:*"),
    samba_active: lines("inactive", "active", "inactive"),
    samba_enabled: lines("disabled", "disabled", "enabled"),
    outside: lines("139 closed", "445 open", "8100 closed", "8099 HTTP 200"),
    bootstrap_http: { status: -1 },
    bootstrap_after: { stdout: "99" },
    files_after: present(KEPT.filter((file) => file !== "/tmp/uploads/test.txt")),
    samba_package: { stdout: "config-files" },
  };
  for (const [name, value] of Object.entries(differences)) {
    const verdict = judge({ ...CLOSED, [name]: value });
    assert.equal(verdict.passed, false, name);
    assert.match(verdict.said, /not in the state this play promises/, `${name}: ${verdict.said}`);
  }
});

/** Every file under `root`, by its path there, with its content: a deletion, a move or a rewrite changes it. */
function filesUnder(root: string): Record<string, string> {
  const entries = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory());
  return Object.fromEntries(entries.map((entry) => join(entry.parentPath, entry.name)).sort()
    .map((path) => [relative(root, path), readFileSync(path, "utf8")]));
}

const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};

/** `systemctl`, `ss`, `kill` and the package tools of a control plane that serves everything, each call written to `$FAKE/calls`. */
function writeFakeCommands(bin: string, uploadPort: number) {
  const record = 'echo "${0##*/} $*" >>"$FAKE/calls"';
  script(join(bin, "systemctl"), `${record}
verb=""; units=""
for argument in "$@"; do
  case "$argument" in -*) ;; *) if [ -z "$verb" ]; then verb=$argument; else units="$units $argument"; fi ;; esac
done
case "$*" in *MainPID*) echo 24051; exit 0 ;; esac
for unit in $units; do
  unit=\${unit%.service}
  case "$verb" in
    show) printf 'Id=%s.service\\nLoadState=loaded\\nUnitFileState=enabled\\n' "$unit"
      if [ -e "$FAKE/stopped-$unit" ]; then echo ActiveState=inactive; else echo ActiveState=active; fi ;;
    is-enabled) if [ -e "$FAKE/disabled-$unit" ]; then echo disabled; else echo enabled; fi ;;
    is-active) if [ -e "$FAKE/stopped-$unit" ]; then echo inactive; else echo active; fi ;;
    stop) : >"$FAKE/stopped-$unit" ;;
    disable) : >"$FAKE/disabled-$unit" ;;
  esac
done`);
  script(join(bin, "ss"), `${record}
case "$1 $2" in "-Hltnp sport = :${uploadPort}") echo '${listener(13361).trim()}' ;; esac`);
  script(join(bin, "dpkg-query"), `${record}\nprintf installed`);
  for (const name of ["kill", "apt", "apt-get", "dpkg"]) script(join(bin, name), record);
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/**
 * A copy of the play under `root`, beside a fake plane that serves everything. The only edits are where the play looks: each kept file's directory is moved under
 * `root`, and each port is one this test owns or knows to be closed, so a task that deleted a kept file would delete the copy.
 */
async function buildFakePlane(root: string, webPort: number) {
  const [plane, bin, fake, ansible] = ["plane", "bin", "fake", "ansible"].map((name) => join(root, name)) as [string, string, string, string];
  for (const directory of [bin, join(fake, "13361"), join(ansible, "tasks")]) mkdirSync(directory, { recursive: true });
  for (const file of KEPT) {
    mkdirSync(dirname(join(plane, file)), { recursive: true });
    writeFileSync(join(plane, file), `the control plane's ${file}\n`);
  }
  writeFileSync(join(fake, "13361", "cmdline"), ["python3", `${plane}/root/upload.py`].map((argument) => `${argument}\0`).join(""));
  const ports: Record<string, number> = { 139: await freePort(), 445: await freePort(), 8100: await freePort(), 8099: webPort };
  writeFakeCommands(bin, ports["8100"]!);
  const moved = readFileSync(PLAY_PATH, "utf8")
    .replace(/\/(etc\/samba|root|srv\/upload|tmp\/uploads)(?![\w-])/g, (directory) => `${plane}${directory}`)
    .replace(/\b(139|445|8100|8099)\b/g, (port) => String(ports[port]));
  writeFileSync(join(ansible, "play.yml"), moved);
  cpSync(join(dirname(PLAY_PATH), "tasks"), join(ansible, "tasks"), { recursive: true });
  writeFileSync(join(ansible, "inventory.yml"), JSON.stringify({ all: { children: { a11y_control: { hosts: {
    "fake-plane": { ansible_host: "127.0.0.1", ansible_connection: "local", ansible_python_interpreter: "{{ ansible_playbook_python }}" },
  } } } } }));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: fake, PROC_ROOT: fake, A11Y_PVE_KEY: "unused", ANSIBLE_HOME: join(root, "home") };
  return { plane, ansible, env, callLog: join(fake, "calls") };
}

/** The whole play, run by ansible on this machine against that fake plane. */
async function runPlayOnFakePlane() {
  const root = mkdtempSync(join(tmpdir(), "close-upload-plane-"));
  const web = createHttpServer((_request, response) => response.end("ok"));
  try {
    const { plane, ansible, env, callLog } = await buildFakePlane(root, await listen(web));
    const before = filesUnder(plane);
    const run = await promisify(execFile)("ansible-playbook", ["-i", "inventory.yml", "play.yml"], { cwd: ansible, env })
      .then(({ stdout }) => ({ passed: true, said: stdout }), (error) => ({ passed: false, said: `${error.stdout}${error.stderr}` }));
    const calls = existsSync(callLog) ? readFileSync(callLog, "utf8").trim().split("\n") : [];
    return { ...run, before, after: filesUnder(plane), calls };
  } finally {
    web.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("run whole against a fake control plane, the play closes the services and deletes nothing", { skip: NO_ANSIBLE }, async () => {
  const run = await runPlayOnFakePlane();
  assert.deepEqual(run.after, run.before, run.said);
  assert.equal(Object.keys(run.before).length, KEPT.length, "positive control: the fake plane holds the kept files");
  assert.equal(run.passed, true, run.said);
  assert.ok(run.calls.includes("kill -TERM 13361"), `positive control: the fakes were the commands run: ${run.calls.join("; ")}`);
  assert.deepEqual(run.calls.filter((call) => /^(apt|apt-get|dpkg) |^systemctl (mask|revert|edit|link)\b/.test(call)), []);
});

// The run above cannot see a package removed through `apt` or `package`, which go to this machine's own package database and not to a command it can fake.
test("the play uses no module that removes packages or files by itself", () => {
  const modules = new Set(TASKS.flatMap((task) => Object.keys(task).filter((key) => key.startsWith("ansible."))));
  const run = ["command", "shell", "systemd"];
  const read = ["assert", "debug", "include_tasks", "set_fact", "stat", "uri", "wait_for"];
  assert.deepEqual([...modules].sort(), [...run, ...read].map((name) => `ansible.builtin.${name}`).sort());
});
