// no-token: gh -- parses `collect-logs.yml` and runs its PowerShell under `pwsh` with stubbed events; no network, no fleet.
/**
 * A11-1151: `collect-logs.yml` brings back what Windows recorded of an Edge crash. The script is taken out of the parsed playbook and RUN, with
 * `Get-WinEvent` and the report folders stood in: what is checked is what it writes, above all that nothing else of an event gets through. It runs under
 * PowerShell 7 here and Windows PowerShell 5.1 on a box, so a real box's reading is step 3 of the ticket's plan.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const COLLECT_LOGS = fileURLToPath(new URL("../ansible/collect-logs.yml", import.meta.url));
const TASK = "Read what Windows recorded of an Edge crash";
const NO_PWSH = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).error ? "pwsh is not installed on this machine" : false;

type Task = { name?: string; register?: string; loop?: { output: number; dest: string }[]; [module: string]: unknown };

function parsedTasks(): Task[] {
  const parse = spawnSync("python3", ["-c",
    "import sys, json, yaml\nprint(json.dumps([t for p in yaml.safe_load(open(sys.argv[1])) for t in p.get('tasks', [])]))", COLLECT_LOGS], { encoding: "utf8" });
  assert.equal(parse.status, 0, parse.stderr);
  return JSON.parse(parse.stdout) as Task[];
}

/** An event as `Get-WinEvent` gives it: an id, a time and the values in order. */
const event = (id: number, values: string[]) => `[pscustomobject]@{ Id = ${id}; TimeCreated = [datetime]'2026-12-29T14:32:01Z'; Properties = @(${values.map((v) => `[pscustomobject]@{ Value = '${v}' }`).join(", ")}) }`;

const PAGE = "https://secret.example/page";
const faulted = (app: string, module = "msedge.dll", code = "c0000005") => event(1000, [app, "155.0.1.2", "6a1b2c3d", module, "155.0.1.2", "6a1b2c3d", code, "00000000012ab3cd", "1f4", PAGE]);
const reported = (name: string, app: string, parameters: string[]) => event(1001, ["1234567890", "4", name, "Not available", "0", app, "155.0.1.2", "6a1b2c3d", ...parameters]);

/** Runs the playbook's own script; `events` is the body of the `Get-WinEvent` that stands in. */
function run(events: string, programData = mkdtempSync(join(tmpdir(), "program-data-"))) {
  const task = parsedTasks().find((t) => String(t.name).startsWith(TASK))!;
  const { script, error_action } = task["ansible.windows.win_powershell"] as { script: string; error_action: string };
  assert.equal(error_action, "stop", "a script that could not read fails the task, never an empty answer");
  const path = join(mkdtempSync(join(tmpdir(), "edge-crashes-")), "script.ps1");
  writeFileSync(path, `$Ansible = [pscustomobject]@{ Changed = $true }\nfunction Get-WinEvent { param($FilterHashtable) ${events} }\n${script}\n"changed=$($Ansible.Changed)"\n`);
  return spawnSync("pwsh", ["-NoProfile", "-File", path], { encoding: "utf8", env: { ...process.env, ProgramData: programData, NO_COLOR: "1" } });
}

/** The script's two JSON texts, each of which may run over several lines. */
function answers(events: string, programData?: string): { text: string; crashes: unknown[]; reports: unknown[] } {
  const result = run(events, programData);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const [, crashes, reports] = result.stdout.replaceAll("\r", "").match(/^(\[\]|\[\n[\s\S]*?\n\])\n(\[\]|\[\n[\s\S]*?\n\])\nchanged=False\n$/)!;
  return { text: result.stdout, crashes: JSON.parse(crashes!) as unknown[], reports: JSON.parse(reports!) as unknown[] };
}

const row = (exceptionCode: string | null, faultingModule: string | null, moduleVersion: string | null, offset: string | null) =>
  ({ time: "2026-12-29T14:32:01.0000000Z", exceptionCode, faultingModule, moduleVersion, offset });

test("A11-1151: an msedge.exe crash is written as time, code, module, version and offset, and nothing else of the event", { skip: NO_PWSH }, () => {
  const read = answers([
    faulted("msedge.exe"),
    reported("APPCRASH", "msedge.exe", ["ntdll.dll", "10.0.26100.1", "6a1b2c3d", "80000003", "000000000009f7a4", PAGE]),
    reported("BEX64", "msedge.exe", ["ucrtbase.dll", "10.0.26100.2", "6a1b2c3d", "00000000000a1b2c", "c0000409", PAGE]),
    reported("AppHangB1", "msedge.exe", ["a1b2", "134217728", PAGE, PAGE, PAGE]),
    faulted("notepad.exe"),
    reported("APPCRASH", "node.exe", ["ntdll.dll", "10.0.26100.1", "6a1b2c3d", "80000003", "000000000009f7a4"]),
  ].join("; "));
  assert.deepEqual(read.crashes, [
    row("c0000005", "msedge.dll", "155.0.1.2", "00000000012ab3cd"),
    row("80000003", "ntdll.dll", "10.0.26100.1", "000000000009f7a4"),
    row("c0000409", "ucrtbase.dll", "10.0.26100.2", "00000000000a1b2c"),
    row(null, null, null, null),
  ]);
  assert.doesNotMatch(read.text, /secret|http/);
});

test("A11-1151: a value of another shape is not written", { skip: NO_PWSH }, () => {
  const bad = event(1000, ["msedge.exe", "x", "x", PAGE, PAGE, "x", PAGE, "c0000005 see page", "x"]);
  assert.deepEqual(answers(bad).crashes, [row(null, null, null, null)]);
});

test("A11-1151: one event is still a list, none is [], and a log that cannot be read fails the script", { skip: NO_PWSH }, () => {
  assert.equal(answers(faulted("msedge.exe")).crashes.length, 1);
  const failing = (id: string) => `Write-Error -ErrorId ${id} -Message 'no' -ErrorAction Stop`;
  assert.deepEqual([answers("").crashes, answers(failing("NoMatchingEventsFound")).crashes], [[], []]);
  assert.notEqual(run(failing("AccessDenied")).status, 0);
});

test("A11-1151: the report folders of msedge.exe are named with their size and time, and no file is copied", { skip: NO_PWSH }, () => {
  const programData = mkdtempSync(join(tmpdir(), "program-data-"));
  const report = (queue: string, name: string) => {
    const dir = join(programData, "Microsoft", "Windows", "WER", queue, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Report.wer"), "12345");
    writeFileSync(join(dir, "memory.hdmp"), PAGE);
  };
  report("ReportArchive", "AppCrash_msedge.exe_1a2b");
  report("ReportQueue", "AppHang_msedge.exe_3c4d");
  report("ReportQueue", "AppCrash_node.exe_5e6f");
  const read = answers("", programData);
  const reports = (read.reports as { queue: string; name: string; bytes: number; time: string }[]).map(({ time, ...rest }) => ({ ...rest, dated: !Number.isNaN(Date.parse(time)) }));
  assert.deepEqual(reports, [
    { queue: "ReportArchive", name: "AppCrash_msedge.exe_1a2b", bytes: 5 + PAGE.length, dated: true },
    { queue: "ReportQueue", name: "AppHang_msedge.exe_3c4d", bytes: 5 + PAGE.length, dated: true },
  ]);
  assert.doesNotMatch(read.text, /secret|http/);
});

test("A11-1151: each of the two answers is written to its own file beside the box's logs, on the control plane", () => {
  const tasks = parsedTasks();
  const keep = tasks.find((t) => String(t.name).startsWith("Keep what Windows recorded"))!;
  assert.equal(tasks.find((t) => String(t.name).startsWith(TASK))!.register, "edge_crashes");
  assert.deepEqual(keep.loop, [{ output: 0, dest: "edge-crashes.json" }, { output: 1, dest: "edge-crash-reports.json" }]);
  assert.deepEqual(keep["ansible.builtin.copy"], { content: "{{ edge_crashes.output[item.output] }}", dest: "{{ a11y_log_dir }}/{{ item.dest }}", mode: "0644" });
  assert.equal(keep.delegate_to, "localhost");
});
