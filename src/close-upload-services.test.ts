/**
 * THE CONTROL PLANE'S UPLOAD DOORS ARE CLOSED WITHOUT DELETING ANYTHING OR KILLING AN UNKNOWN PROGRAM (A11-826).
 *
 * The scripts are taken out of `ansible/close-upload-services.yml` with `python3 -I`, as `nvda-relay-listener.test.ts` does, and RUN: the one that names what holds
 * 8100 against a fake `ss` and process table, and the outside probe against real loopback ports.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("the play deletes nothing: no task is `state: absent` or runs a removing command", () => {
  const text = JSON.stringify(TASKS);
  assert.doesNotMatch(text, /"state":"absent"/);
  assert.doesNotMatch(text, /\b(rm|unlink|shred|apt|apt-get|dpkg --(remove|purge))\b|ansible\.builtin\.(apt|package|file)"/);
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
