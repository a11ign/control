/**
 * A11-643: THE SCALING THE FLEET PINS, WRITTEN, READ BACK, AND PROVEN AFTER A RESTART.
 *
 * Two halves, each the shipped file with only Windows faked:
 *   - THE ROLE'S `tasks/display-scale.yml`, with the real `tasks/run-interactive.yml`, through the real `ansible-playbook` on a local host.
 *   - THE SCRIPT `files/set-display-scale.ps1`, under `pwsh`, with its registry cmdlets and its Win32 calls replaced.
 * Where a tool is absent the tests say so by name rather than pass.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ANSIBLE = fileURLToPath(new URL("../../ansible/", import.meta.url));
const ROLE = join(ANSIBLE, "roles", "worker");
const SCRIPT = join(ROLE, "files", "set-display-scale.ps1");
const has = (tool: string) => spawnSync(tool, ["--version"], { encoding: "utf8" }).status === 0;
const NO_ANSIBLE = has("ansible-playbook") ? false : "ansible-playbook is not installed on this machine, so the role's tasks cannot be run";
const NO_PWSH = has("pwsh") ? false : "pwsh is not installed on this machine, so the script cannot be run";

const scratch: string[] = [];
const scratchDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "display-scale-"));
  scratch.push(dir);
  return dir;
};
after(() => { for (const dir of scratch) rmSync(dir, { recursive: true, force: true }); });

/** The script's exit code for a screen that does not read the pinned DPI yet. */
const RESTART_NEEDED = 75;

// --- the role's tasks -------------------------------------------------------------------------------------------------

/** An action plugin answering in place of a Windows module; every call is appended to the run's log. */
function fakeModule(dir: string, collection: string, name: string, answer: string): void {
  const plugins = join(dir, "collections", "ansible_collections", ...collection.split("."), "plugins");
  for (const kind of ["action", "modules"]) mkdirSync(join(plugins, kind), { recursive: true });
  writeFileSync(join(plugins, "modules", `${name}.py`), "");
  writeFileSync(join(plugins, "action", `${name}.py`), [
    "import json",
    "from ansible.plugins.action import ActionBase",
    "",
    "class ActionModule(ActionBase):",
    "    def run(self, tmp=None, task_vars=None):",
    "        log = task_vars['fake_log']",
    "        with open(log, 'a') as record:",
    `            record.write(json.dumps({'module': '${name}', 'args': self._task.args}, default=str) + '\\n')`,
    `        ${answer}`,
    "",
  ].join("\n"));
}

/** `win_shell` as `run-interactive.yml` uses it: each collected result takes the next exit code the test gave. */
const SHELL_ANSWER = [
  "command = self._task.args.get('_raw_params', '')",
  "if 'Get-ScheduledTaskInfo' in command:",
  "    reads = sum(1 for line in open(log) if 'Get-ScheduledTaskInfo' in line)",
  "    return {'changed': False, 'rc': 0, 'stdout': 'EXITCODE=%s' % task_vars['fake_exits'][reads - 1], 'stdout_lines': []}",
  "return {'changed': False, 'rc': 0, 'stdout': 'Ready', 'stdout_lines': ['Ready']}",
].join("\n        ");

type Call = { module: string; args: Record<string, unknown> };

/** The role's tasks on one local host, whose runs of the script exit with `exits` in turn. */
function runTasks(exits: number[]): { status: number | null; out: string; calls: Call[] } {
  const dir = scratchDir();
  const log = join(dir, "calls.jsonl");
  writeFileSync(log, "");
  cpSync(join(ANSIBLE, "tasks", "run-interactive.yml"), join(dir, "tasks", "run-interactive.yml"), { recursive: true });
  mkdirSync(join(dir, "files"));
  cpSync(SCRIPT, join(dir, "files", "set-display-scale.ps1"));
  cpSync(join(ROLE, "tasks", "display-scale.yml"), join(dir, "display-scale.yml"));
  fakeModule(dir, "ansible.windows", "win_copy", "return {'changed': True}");
  fakeModule(dir, "ansible.windows", "win_file", "return {'changed': False}");
  fakeModule(dir, "ansible.windows", "win_shell", SHELL_ANSWER);
  fakeModule(dir, "ansible.windows", "win_reboot", "return {'changed': True, 'rebooted': True}");
  fakeModule(dir, "community.windows", "win_scheduled_task", "return {'changed': True}");
  writeFileSync(join(dir, "play.yml"), JSON.stringify([{
    hosts: "all", gather_facts: false, vars_files: [join(ROLE, "defaults", "main.yml")], tasks: [{ "ansible.builtin.import_tasks": "display-scale.yml" }],
  }]));
  writeFileSync(join(dir, "inventory.json"), JSON.stringify({ all: { hosts: { "a11y-worker-2": {
    ansible_connection: "local", ansible_become: false, ansible_user: "witness", fake_exits: exits, fake_log: log,
  } } } }));
  writeFileSync(join(dir, "ansible.cfg"), "[defaults]\nlocalhost_warning = False\n");
  const result = spawnSync("ansible-playbook", ["-i", "inventory.json", "play.yml"], {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, ANSIBLE_CONFIG: join(dir, "ansible.cfg"), ANSIBLE_COLLECTIONS_PATH: join(dir, "collections"), ANSIBLE_NOCOLOR: "1" },
  });
  const calls = readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Call);
  return { status: result.status, out: `${result.stdout}\n${result.stderr}`, calls };
}

const restarts = (calls: Call[]) => calls.filter((call) => call.module === "win_reboot").length;
/** The command lines of the one-shot tasks the run registered, one for each run of the script. */
const scriptRuns = (calls: Call[]) => calls.flatMap((call) =>
  call.module === "win_scheduled_task" && Array.isArray(call.args.actions)
    ? (call.args.actions as { arguments: string }[]).map((action) => action.arguments) : []);

test("a box that already reads the pinned DPI runs the script once, at the pinned percentage, and is not restarted", { skip: NO_ANSIBLE }, () => {
  const { status, out, calls } = runTasks([0]);
  assert.equal(status, 0, out);
  assert.equal(restarts(calls), 0);
  assert.equal(scriptRuns(calls).length, 1, out);
  assert.match(scriptRuns(calls)[0], /set-display-scale\.ps1' -Percent 100; exit \$LASTEXITCODE/);
});

test("a box that reads another DPI is restarted once and read again", { skip: NO_ANSIBLE }, () => {
  const { status, out, calls } = runTasks([RESTART_NEEDED, 0]);
  assert.equal(status, 0, out);
  assert.equal(restarts(calls), 1);
  assert.equal(scriptRuns(calls).length, 2, out);
});

test("a box that still reads another DPI after the restart FAILS by name, and is restarted no further", { skip: NO_ANSIBLE }, () => {
  const { status, out, calls } = runTasks([RESTART_NEEDED, RESTART_NEEDED]);
  assert.notEqual(status, 0, out);
  assert.match(out, /a11y-display-scale exited 75 on a11y-worker-2/);
  assert.equal(restarts(calls), 1);
});

test("a script that fails outright stops the box before any restart", { skip: NO_ANSIBLE }, () => {
  const { status, out, calls } = runTasks([1]);
  assert.notEqual(status, 0, out);
  assert.equal(restarts(calls), 0);
});

test("the scaling is pinned before the mode, and read again after the mode and its logon task", () => {
  const tasks = readFileSync(join(ROLE, "tasks", "display.yml"), "utf8");
  const [before, second] = [...tasks.matchAll(/import_tasks: display-scale\.yml/g)].map((found) => found.index);
  assert.ok(before !== undefined && second !== undefined, "display.yml must import display-scale.yml twice");
  const mode = tasks.indexOf("\n- name: The display mode the fleet pins");
  const logon = tasks.indexOf("\n- name: Register the display-mode logon task");
  assert.ok(before < mode, "a restart before the mode is pinned cannot undo it");
  assert.ok(second > logon && logon > mode, "a restart after the mode must find the logon task already holding it");
});

// --- the script -------------------------------------------------------------------------------------------------------

/** The Win32 calls, answered from the environment, and the registry cmdlets, which print what they were asked. */
const FAKE_WINDOWS = `
Add-Type -TypeDefinition @'
using System;
namespace A11y { public static class Dpi {
  static int Fake(string name) { return int.Parse(Environment.GetEnvironmentVariable(name)); }
  public static int SetProcessDpiAwareness(int a) { return 0; }
  public static int GetProcessDpiAwareness(IntPtr p, out int a) { a = Fake("FAKE_AWARENESS"); return 0; }
  public static IntPtr MonitorFromWindow(IntPtr w, uint f) { return IntPtr.Zero; }
  public static int GetDpiForMonitor(IntPtr m, int t, out uint x, out uint y) { x = y = (uint)Fake("FAKE_DPI"); return Fake("FAKE_RESULT"); }
}}
'@
function global:Add-Type { }
function global:Set-ItemProperty($Path, $Name, $Value, $Type) { Write-Host "SET $Path|$Name|$Value|$Type" }
function global:Test-Path($Path) { $true }
function global:Get-ChildItem($Path) { [pscustomobject]@{ PSPath = "$Path\\MONITOR1" } }
function global:Remove-ItemProperty($Path, $Name, $ErrorAction) { Write-Host "REMOVE $Path|$Name" }
& $env:SCRIPT -Percent ([int]$env:PERCENT)
exit $LASTEXITCODE
`;

function runScript({ percent = 100, dpi = 96, awareness = 2, result = 0 }): { status: number | null; out: string } {
  assert.ok(existsSync(SCRIPT), "files/set-display-scale.ps1 is gone");
  const harness = join(scratchDir(), "harness.ps1");
  writeFileSync(harness, FAKE_WINDOWS);
  const run = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", harness], {
    encoding: "utf8",
    env: { ...process.env, SCRIPT, PERCENT: String(percent), FAKE_DPI: String(dpi), FAKE_AWARENESS: String(awareness), FAKE_RESULT: String(result) },
  });
  return { status: run.status, out: `${run.stdout}\n${run.stderr}` };
}

const DESKTOP = "HKCU:\\Control Panel\\Desktop";

test("the script writes the pinned DPI for every display, drops the per-monitor override, and exits 0 when the screen reads it", { skip: NO_PWSH }, () => {
  const { status, out } = runScript({});
  assert.equal(status, 0, out);
  assert.ok(out.includes(`SET ${DESKTOP}|LogPixels|96|DWord`), out);
  assert.ok(out.includes(`SET ${DESKTOP}|Win8DpiScaling|1|DWord`), out);
  assert.ok(out.includes(`REMOVE ${DESKTOP}\\PerMonitorSettings\\MONITOR1|DpiValue`), out);
});

test("the script takes the DPI from the percentage it is given", { skip: NO_PWSH }, () => {
  const { status, out } = runScript({ percent: 125, dpi: 120 });
  assert.equal(status, 0, out);
  assert.ok(out.includes(`SET ${DESKTOP}|LogPixels|120|DWord`), out);
});

test("the script exits 75, naming what it read, when the screen reads another DPI", { skip: NO_PWSH }, () => {
  const { status, out } = runScript({ dpi: 144 });
  assert.equal(status, RESTART_NEEDED, out);
  assert.match(out, /the screen reads 144 DPI, pinned 96/);
});

test("the script FAILS, never passes, when it cannot be told the real DPI", { skip: NO_PWSH }, () => {
  for (const blind of [{ awareness: 0 }, { result: 5 }]) {
    const { status, out } = runScript(blind);
    assert.ok(status !== 0 && status !== RESTART_NEEDED, `${JSON.stringify(blind)} exited ${status}: ${out}`);
  }
});

test("the script's Win32 declarations compile (the tests above replace Add-Type, so they never do)", { skip: NO_PWSH }, () => {
  const declared = /(Add-Type -Namespace A11y -Name Dpi -MemberDefinition @'\n[\s\S]*?\n'@)\n/.exec(readFileSync(SCRIPT, "utf8"))?.[1];
  assert.ok(declared, "the script no longer declares A11y.Dpi with Add-Type");
  const file = join(scratchDir(), "compile.ps1");
  writeFileSync(file, `$ErrorActionPreference = 'Stop'\n${declared}\nif (-not [A11y.Dpi].GetMethod('GetDpiForMonitor')) { exit 1 }\n`);
  const run = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", file], { encoding: "utf8" });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
});
