/**
 * NOTHING LETS THE NETWORK REACH NVDA'S RELAY (TCP 6837), AND A READ-BACK THAT FAILS WHEN SOMETHING DOES (A11-803).
 *
 * guidepup 0.31.0's NVDA relay listens on all interfaces with publicly known credentials (GHSA-pgj9-93hp-rgjq). Windows' default inbound block has kept 6837
 * unreachable, and nothing of ours declared it. The LAST task of `tasks/firewall.yml` reads the EFFECTIVE firewall state (`-PolicyStore ActiveStore`) and fails when
 * a profile is off, a profile's default inbound action is not Block, an enabled inbound allow rule admits TCP 6837 or is for NVDA's program, or the read is
 * incomplete. It changes nothing, and there is NO block rule: one broke capture on a box, for a reason not known (the owner's decision on A11-803).
 *
 * The script is taken out of the YAML with `python3 -I` (this package has no dependencies, ADR 0012) and RUN under `pwsh` against fake firewall data, the way
 * `display-scale.test.ts` runs its script, so a box that must fail is shown to fail and not only to contain a line. Each fault has a CONTROL: the same box
 * against a copy of the script with that one check removed, which must accept it (and the edit must have changed the script). Where `pwsh` is absent the tests
 * say so by name.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const FIREWALL_PATH = fileURLToPath(new URL("../../ansible/roles/worker/tasks/firewall.yml", import.meta.url));
const NO_PWSH = spawnSync("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8" }).status === 0
  ? false
  : "pwsh is not installed on this machine, so the read-back script cannot be run";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Task = Record<string, any>;
const TASKS: Task[] = JSON.parse(execFileSync("python3", ["-I", "-c",
  "import sys, json, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))", FIREWALL_PATH], { encoding: "utf8" }));

const RULE_MODULE = "community.windows.win_firewall_rule";
const SCRIPT_MODULE = "ansible.windows.win_powershell";
const READ_BACK_NAME = "Read back that nothing lets the network reach NVDA's relay";

const readBackOf = (tasks: Task[]): Task | undefined => tasks.find((task) => task.name === READ_BACK_NAME);
const scriptOf = (task: Task | undefined): string => String(task?.[SCRIPT_MODULE]?.script ?? "");
const SCRIPT = scriptOf(readBackOf(TASKS));

// --- the file's own shape ---------------------------------------------------------------------------------------------

/** What is wrong with the read-back task's settings, as a list. Empty means a last, privileged, check-mode-safe task that reports no change. */
function settingViolations(tasks: Task[]): string[] {
  const task = readBackOf(tasks);
  if (!task) return ["there is no read-back task"];
  const script = scriptOf(task);
  const checks: Array<[string, boolean]> = [
    ["the read-back is not the last task", tasks[tasks.length - 1] !== task],
    ["the read-back is not skipped under --check", task.when !== "not ansible_check_mode"],
    ["the read-back reports a change", task.changed_when !== false],
    ["the read-back is not privileged", task.become !== true],
    ["the read-back is not tagged firewall_readback", !(task.tags ?? []).includes("firewall_readback")],
    ["the script does not say it changed nothing", !script.includes("$Ansible.Changed = $false")],
    ["the script reads no -PolicyStore ActiveStore", !script.includes("-PolicyStore ActiveStore")],
  ];
  return checks.filter(([, wrong]) => wrong).map(([message]) => message);
}

/** What the read-back's script writes. Empty means it only reads. */
function writeViolations(tasks: Task[]): string[] {
  const written = scriptOf(readBackOf(tasks)).match(/\b(Set|New|Remove|Enable|Disable)-NetFirewall\w*/g) ?? [];
  return written.map((cmdlet) => `the read-back calls ${cmdlet}`);
}

/** What lays a rule it must not, or writes a profile. Empty means no block rule for 6837, no inbound block rule, and no write to a profile's Enabled or default action. */
function layingViolations(tasks: Task[]): string[] {
  const found: string[] = [];
  for (const task of tasks) {
    const rule = task[RULE_MODULE];
    if (rule && String(rule.localport) === "6837") found.push(`'${task.name}' lays a rule for 6837`);
    if (rule && rule.direction === "in" && rule.action === "block") found.push(`'${task.name}' lays an inbound block rule`);
    if ("ansible.windows.win_firewall" in task) found.push(`'${task.name}' manages a profile through win_firewall`);
    const text = scriptOf(task);
    for (const line of text.split("\n")) {
      if (/Set-NetFirewallProfile/.test(line) && /-Enabled|-DefaultInboundAction/.test(line)) found.push(`'${task.name}' writes a profile's Enabled or default action`);
    }
  }
  return found;
}

/** What is missing of the worker port and SSH allow rules. */
function allowRuleViolations(tasks: Task[]): string[] {
  const allows = (port: string) => tasks.some((task) => {
    const rule = task[RULE_MODULE];
    return rule && String(rule.localport) === port && rule.direction === "in" && rule.action === "allow" && rule.state === "present" && rule.enabled === true;
  });
  return [["{{ worker_port }}", "the worker port allow rule"], ["22", "the SSH allow rule"]].filter(([port]) => !allows(port)).map(([, name]) => `${name} is missing`);
}

const clone = (tasks: Task[]): Task[] => JSON.parse(JSON.stringify(tasks));

test("the read-back is the last task, is privileged, skips --check, reports no change and reads the effective state", () => {
  assert.deepEqual(settingViolations(TASKS), []);
});

test("controls: each setting of the read-back, broken, is reported", () => {
  const mutations: Array<[string, (tasks: Task[]) => void, string]> = [
    ["moved off last", (tasks) => { tasks.push({ name: "later", "ansible.builtin.debug": { msg: "x" } }); }, "not the last task"],
    ["no skip under --check", (tasks) => { delete readBackOf(tasks)!.when; }, "not skipped under --check"],
    ["reports a change", (tasks) => { delete readBackOf(tasks)!.changed_when; }, "reports a change"],
    ["not privileged", (tasks) => { readBackOf(tasks)!.become = false; }, "not privileged"],
    ["no tag", (tasks) => { delete readBackOf(tasks)!.tags; }, "not tagged"],
    ["Changed not cleared", (tasks) => { readBackOf(tasks)![SCRIPT_MODULE].script = SCRIPT.replace("$Ansible.Changed = $false", ""); }, "changed nothing"],
    ["persistent store", (tasks) => { readBackOf(tasks)![SCRIPT_MODULE].script = SCRIPT.split("-PolicyStore ActiveStore").join(""); }, "ActiveStore"],
  ];
  for (const [label, mutate, expected] of mutations) {
    const tasks = clone(TASKS);
    mutate(tasks);
    assert.ok(settingViolations(tasks).some((message) => message.includes(expected)), `${label}: ${expected}`);
  }
});

test("the read-back's script calls no Set-, New-, Remove-, Enable- or Disable-NetFirewall cmdlet", () => {
  assert.deepEqual(writeViolations(TASKS), []);
  for (const cmdlet of ["Set-NetFirewallProfile", "New-NetFirewallRule", "Remove-NetFirewallRule", "Enable-NetFirewallRule", "Disable-NetFirewallRule"]) {
    const tasks = clone(TASKS);
    readBackOf(tasks)![SCRIPT_MODULE].script += `\n${cmdlet} -Name x\n`;
    assert.deepEqual(writeViolations(tasks), [`the read-back calls ${cmdlet}`]);
  }
});

test("no task lays a rule for 6837 or an inbound block rule, and none writes a profile's Enabled or default action", () => {
  assert.deepEqual(layingViolations(TASKS), []);
  const withRule = (rule: Task): Task[] => [...clone(TASKS), { name: "added", [RULE_MODULE]: { name: "x", protocol: "tcp", state: "present", ...rule } }];
  assert.equal(layingViolations(withRule({ localport: 6837, direction: "in", action: "allow" })).length, 1, "a rule for 6837");
  assert.equal(layingViolations(withRule({ localport: 9000, direction: "in", action: "block" })).length, 1, "an inbound block rule");
  assert.deepEqual(layingViolations(withRule({ localport: 9000, direction: "out", action: "block" })), [], "an outbound block rule is the freeze's");
  const profile = (flag: string): Task[] => [...clone(TASKS), { name: "added", "ansible.windows.win_powershell": { script: `Set-NetFirewallProfile -Profile Public ${flag}` } }];
  assert.equal(layingViolations(profile("-Enabled False")).length, 1, "a profile switched off");
  assert.equal(layingViolations(profile("-DefaultInboundAction Allow")).length, 1, "a default action written");
  assert.deepEqual(layingViolations(profile("-NotifyOnListen False")), [], "NotifyOnListen is the allow-app alert's");
  assert.equal(layingViolations([...clone(TASKS), { name: "added", "ansible.windows.win_firewall": { state: "disabled" } }]).length, 1, "win_firewall");
});

test("the worker port and SSH allow rules are still laid", () => {
  assert.deepEqual(allowRuleViolations(TASKS), []);
  for (const port of ["{{ worker_port }}", "22"]) {
    const tasks = clone(TASKS).filter((task) => String(task[RULE_MODULE]?.localport) !== port);
    assert.equal(allowRuleViolations(tasks).length, 1, port);
  }
});

// --- the script, run ----------------------------------------------------------------------------------------------------

type Profile = { Name: string; Enabled: string; DefaultInboundAction: string };
type Rule = { DisplayName: string; Name?: string; Owner?: string; NoFilters?: boolean; Profile: string; Protocol: string; LocalPort: string | string[]; Program: string; Package?: string; RemoteAddress?: string; Enabled?: string; Direction?: string; Action?: string };
type Scenario = { profiles: Profile[]; rules: Rule[]; failing?: string };

const profile = (Name: string, over: Partial<Profile> = {}): Profile => ({ Name, Enabled: "True", DefaultInboundAction: "Block", ...over });
const THREE = (over: Partial<Record<string, Partial<Profile>>> = {}): Profile[] => ["Domain", "Private", "Public"].map((name) => profile(name, over[name]));
const rule = (DisplayName: string, over: Partial<Rule> = {}): Rule => ({ DisplayName, Profile: "Any", Protocol: "TCP", LocalPort: "Any", Program: "Any", RemoteAddress: "Any", ...over });
const OURS: Rule[] = [rule("a11ign worker 8765", { LocalPort: "8765" }), rule("OpenSSH Server (a11ign)", { LocalPort: "22" })];
const box = (extra: Rule[] = [], profiles: Profile[] = THREE()): Scenario => ({ profiles, rules: [...OURS, ...extra] });

/** The shape Windows ships for an app package: any port and program, an EMPTY Package in the filter, an owner, and a "<package family>S-<SID>-In-Allow-ServerCapability" name. */
const PACKAGE_RULE: Rule = rule("Start", { Protocol: "Any", Owner: "S-1-5-21-1-2-3-1000", Name: "Microsoft.WindowsStore_8wekyb3d8bbweS-1-5-21-1-2-3-1000-In-Allow-ServerCapability" });

/** Windows' own kinds of rule that must NOT fail a box: another program on any port, an app package, UDP, disabled, outbound, and a block. */
const HARMLESS: Rule[] = [
  rule("Core Networking - DHCP", { Protocol: "UDP", LocalPort: "68", Program: "C:\\Windows\\system32\\svchost.exe" }),
  rule("Remote Desktop - User Mode (TCP-In)", { LocalPort: "Any", Program: "C:\\Windows\\system32\\svchost.exe" }),
  rule("Microsoft Edge (mDNS-In)", { Protocol: "UDP", LocalPort: "5353", Program: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" }),
  rule("Some app package", { LocalPort: "Any", Program: "Any", Package: "S-1-15-2-1-2-3-4-5-6-7" }),
  PACKAGE_RULE,
  rule("UDP for the relay port", { Protocol: "UDP", LocalPort: "6837" }),
  rule("Disabled allow for the relay port", { LocalPort: "6837", Enabled: "False" }),
  rule("Outbound for the relay port", { LocalPort: "6837", Direction: "Outbound" }),
  rule("A block for the relay port", { LocalPort: "6837", Action: "Block" }),
  rule("A port beside it", { LocalPort: ["6836", "6838", "6800-6836", "6838-6900"] }),
];

type Fault = "Fpkg" | "F1" | "F2" | "F3" | "F3any" | "F4" | "F5b" | "F5c" | "F5f" | "F5err";
type Case = { id: string; scenario: Scenario; script?: string };
type Outcome = { ok: boolean; message: string };

/** The script without the lines that carry `tag`: the same check, removed. The edit must have changed it. */
function without(tag: Fault): string {
  const kept = SCRIPT.split("\n").filter((line) => !line.trimEnd().endsWith(`# ${tag}`));
  const copy = kept.join("\n");
  assert.notEqual(copy, SCRIPT, `no line of the script carries ${tag}`);
  return copy;
}
/** The script that does not stop at an error, for the control of an error that must fail the read. */
const lenient = (): string => {
  const copy = SCRIPT.replace("$ErrorActionPreference = 'Stop'", "$ErrorActionPreference = 'SilentlyContinue'");
  assert.notEqual(copy, SCRIPT, "the edit changed nothing");
  return copy;
};

const HARNESS = String.raw`
param([string]$CasesPath)
$cases = Get-Content -Raw $CasesPath | ConvertFrom-Json
function Resolve-Failing($name) { if ($global:Scenario.failing -eq $name) { Write-Error "$name failed" } }
function Get-NetFirewallProfile {
  [CmdletBinding()] param([string]$PolicyStore, [string[]]$Profile)
  Resolve-Failing 'Get-NetFirewallProfile'
  foreach ($p in $global:Scenario.profiles) {
    if ($Profile -and $Profile -notcontains $p.Name) { continue }
    if ($PolicyStore -eq 'ActiveStore') { $p } else { [pscustomobject]@{ Name = $p.Name; Enabled = 'NotConfigured'; DefaultInboundAction = 'NotConfigured' } }
  }
}
function Get-NetFirewallRule {
  [CmdletBinding()] param([string]$PolicyStore, [string]$Direction, [string]$Action, [string]$Enabled)
  Resolve-Failing 'Get-NetFirewallRule'
  if ($PolicyStore -ne 'ActiveStore') { return }
  foreach ($r in $global:Scenario.rules) {
    $ruleEnabled = if ($r.Enabled) { $r.Enabled } else { 'True' }
    $ruleDirection = if ($r.Direction) { $r.Direction } else { 'Inbound' }
    $ruleAction = if ($r.Action) { $r.Action } else { 'Allow' }
    if ($Direction -and $Direction -ne $ruleDirection) { continue }
    if ($Action -and $Action -ne $ruleAction) { continue }
    if ($Enabled -and $Enabled -ne $ruleEnabled) { continue }
    [pscustomobject]@{ DisplayName = $r.DisplayName; Name = $r.Name; Owner = $r.Owner; Profile = $r.Profile; Enabled = $ruleEnabled; Direction = $ruleDirection; Action = $ruleAction; Data = $r }
  }
}
function Get-NetFirewallPortFilter { [CmdletBinding()] param([Parameter(ValueFromPipeline)]$InputObject)
  process { Resolve-Failing 'Get-NetFirewallPortFilter'; if ($InputObject.Data.NoFilters) { return }; [pscustomobject]@{ Protocol = $InputObject.Data.Protocol; LocalPort = $InputObject.Data.LocalPort } } }
function Get-NetFirewallApplicationFilter { [CmdletBinding()] param([Parameter(ValueFromPipeline)]$InputObject)
  process { Resolve-Failing 'Get-NetFirewallApplicationFilter'; if ($InputObject.Data.NoFilters) { return }; [pscustomobject]@{ Program = $InputObject.Data.Program; Package = $(if ($InputObject.Data.Package) { $InputObject.Data.Package } else { 'Any' }) } } }
function Get-NetFirewallAddressFilter { [CmdletBinding()] param([Parameter(ValueFromPipeline)]$InputObject)
  process { Resolve-Failing 'Get-NetFirewallAddressFilter'; if ($InputObject.Data.NoFilters) { return }; [pscustomobject]@{ RemoteAddress = $InputObject.Data.RemoteAddress } } }
$results = foreach ($case in $cases) {
  $global:Scenario = $case.scenario
  $Ansible = [pscustomobject]@{ Changed = $null; CheckMode = $false }
  $outcome = try { $out = & ([scriptblock]::Create($case.script)); @{ id = $case.id; ok = $true; message = "$out" } } catch { @{ id = $case.id; ok = $false; message = $_.Exception.Message } }
  $outcome
}
ConvertTo-Json -Compress -Depth 6 -InputObject @($results)
`;

function run(cases: Case[]): Map<string, Outcome> {
  const dir = mkdtempSync(join(tmpdir(), "nvda-relay-firewall-"));
  try {
    writeFileSync(join(dir, "harness.ps1"), HARNESS);
    writeFileSync(join(dir, "cases.json"), JSON.stringify(cases.map((c) => ({ id: c.id, scenario: { failing: "", ...c.scenario }, script: c.script ?? SCRIPT }))));
    const result = spawnSync("pwsh", ["-NoProfile", "-File", join(dir, "harness.ps1"), join(dir, "cases.json")], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    assert.equal(result.status, 0, `pwsh failed: ${result.stderr}${result.stdout}`);
    const parsed = JSON.parse(result.stdout) as Array<{ id: string } & Outcome>;
    assert.equal(parsed.length, cases.length, "every case answered");
    return new Map(parsed.map((outcome) => [outcome.id, outcome]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type Failing = { id: string; scenario: Scenario; fault: Fault; says: RegExp; control?: string };
const FAILING: Failing[] = [
  ...["Domain", "Private", "Public"].flatMap((name): Failing[] => [
    { id: `${name} profile off`, scenario: box([], THREE({ [name]: { Enabled: "False" } })), fault: "F1", says: new RegExp(`the ${name} profile is not enabled`) },
    { id: `${name} profile allows inbound`, scenario: box([], THREE({ [name]: { DefaultInboundAction: "Allow" } })), fault: "F2", says: new RegExp(`the ${name} profile's effective default inbound action is Allow, not Block`) },
    { id: `${name} profile not configured`, scenario: box([], THREE({ [name]: { DefaultInboundAction: "NotConfigured" } })), fault: "F2", says: new RegExp(`the ${name} profile's effective default inbound action is NotConfigured`) },
  ]),
  { id: "allow rule for 6837", scenario: box([rule("Relay", { LocalPort: "6837" })]), fault: "F3", says: /admits TCP 6837: 'Relay'/ },
  { id: "allow rule for a range holding 6837", scenario: box([rule("Relay range", { LocalPort: "6800-6900" })]), fault: "F3", says: /admits TCP 6837: 'Relay range'/ },
  { id: "allow rule for an array holding 6837", scenario: box([rule("Relay array", { LocalPort: ["80", "6837", "443"] })]), fault: "F3", says: /admits TCP 6837: 'Relay array'/ },
  { id: "allow rule for a comma list holding 6837", scenario: box([rule("Relay list", { LocalPort: "80,6837" })]), fault: "F3", says: /admits TCP 6837: 'Relay list'/ },
  { id: "allow rule for 6837 naming another program", scenario: box([rule("Relay other", { LocalPort: "6837", Program: "C:\\Windows\\system32\\svchost.exe" })]), fault: "F3", says: /admits TCP 6837: 'Relay other'/ },
  { id: "allow rule for 6837 under Any", scenario: box([rule("Relay any", { Protocol: "Any", LocalPort: "6837" })]), fault: "F3", says: /admits TCP 6837: 'Relay any'/ },
  { id: "allow rule for 6837 as protocol 6", scenario: box([rule("Relay six", { Protocol: "6", LocalPort: "6837" })]), fault: "F3", says: /admits TCP 6837: 'Relay six'/ },
  { id: "allow rule for any port and program, TCP", scenario: box([rule("Everything TCP")]), fault: "F3any", says: /any port for any program.*'Everything TCP'/ },
  { id: "allow rule for any port and program, Any", scenario: box([rule("Everything", { Protocol: "Any" })]), fault: "F3any", says: /any port for any program.*'Everything'/ },
  { id: "allow rule for any port with an empty program", scenario: box([rule("Everything empty", { Program: "" })]), fault: "F3any", says: /any port for any program.*'Everything empty'/ },
  { id: "program-only rule for nvda.exe", scenario: box([rule("NVDA", { Protocol: "UDP", LocalPort: "9999", Program: "C:\\Program Files (x86)\\NVDA\\nvda.exe" })]), fault: "F4", says: /for NVDA's program: 'NVDA'/ },
  { id: "program-only rule for an NVDA helper", scenario: box([rule("NVDA helper", { Protocol: "UDP", LocalPort: "9999", Program: "C:\\Program Files (x86)\\NVDA\\nvda_slave.exe" })]), fault: "F4", says: /for NVDA's program: 'NVDA helper'/ },
  { id: "program-only rule in upper case", scenario: box([rule("NVDA loud", { Protocol: "UDP", LocalPort: "9999", Program: "C:\\GUIDEPUP\\NVDA\\NVDA.EXE" })]), fault: "F4", says: /for NVDA's program: 'NVDA loud'/ },
  { id: "a rule whose filters do not come back", scenario: box([{ ...rule("Unread"), NoFilters: true }]), fault: "F5f", says: /filter did not come back for 'Unread'/ },
  { id: "a lookalike with no owner", scenario: box([{ ...PACKAGE_RULE, DisplayName: "Lookalike A", Owner: "" }]), fault: "F3any", says: /'Lookalike A'/ },
  { id: "a lookalike whose name only ends the same", scenario: box([{ ...PACKAGE_RULE, DisplayName: "Lookalike B", Name: "Allow everything-In-Allow-ServerCapability" }]), fault: "F3any", says: /'Lookalike B'/ },
  { id: "a lookalike with another name", scenario: box([{ ...PACKAGE_RULE, DisplayName: "Lookalike C", Name: "Allow everything" }]), fault: "F3any", says: /'Lookalike C'/ },
  { id: "a packaged rule for 6837 still counts", scenario: box([rule("Relay package", { LocalPort: "6837", Package: "S-1-15-2-1" })]), fault: "F3", says: /admits TCP 6837: 'Relay package'/ },
  { id: "two profiles come back", scenario: box([], THREE().slice(0, 2)), fault: "F5b", says: /2 firewall profiles came back, not three/ },
  { id: "no allow rules come back", scenario: { profiles: THREE(), rules: [] }, fault: "F5c", says: /no enabled inbound allow rule came back/ },
];

/** A cmdlet that errors fails the read, and says so. */
const ERRORING = ["Get-NetFirewallProfile", "Get-NetFirewallRule", "Get-NetFirewallPortFilter", "Get-NetFirewallApplicationFilter", "Get-NetFirewallAddressFilter"];

test("boxes that must pass: ours alone, and ours beside Windows' own harmless rules", { skip: NO_PWSH }, () => {
  const out = run([{ id: "healthy", scenario: box() }, { id: "harmless", scenario: box(HARMLESS) }]);
  for (const id of ["healthy", "harmless"]) {
    assert.equal(out.get(id)?.ok, true, `${id}: ${out.get(id)?.message}`);
    assert.match(out.get(id)!.message, /Every firewall profile is on/);
  }
});

test("boxes that must fail: each fault is named, and every fault is named once the read is done", { skip: NO_PWSH }, () => {
  const out = run(FAILING.map((c) => ({ id: c.id, scenario: c.scenario })));
  for (const c of FAILING) {
    const outcome = out.get(c.id)!;
    assert.equal(outcome.ok, false, `${c.id} must fail`);
    assert.match(outcome.message, /nothing was changed/, c.id);
    assert.match(outcome.message, c.says, c.id);
  }
});

test("a rule that is not ours does not hide a fault: the message names the rule, port, program, profile and remote address", { skip: NO_PWSH }, () => {
  const out = run([{ id: "named", scenario: box([rule("Relay", { Profile: "Public", LocalPort: "6837", Program: "C:\\x\\y.exe", RemoteAddress: "LocalSubnet" })]) }]);
  assert.match(out.get("named")!.message, /'Relay' \(protocol TCP, port 6837, program 'C:\\x\\y\.exe', profile Public, remote LocalSubnet\)/);
});

test("a cmdlet that errors fails the read, whichever cmdlet it is", { skip: NO_PWSH }, () => {
  const out = run(ERRORING.map((failing) => ({ id: failing, scenario: { ...box(), failing } })));
  for (const failing of ERRORING) {
    assert.equal(out.get(failing)!.ok, false, `${failing} must fail the read`);
    assert.match(out.get(failing)!.message, /the read was incomplete: .*failed/, failing);
    assert.match(out.get(failing)!.message, /nothing was changed/, failing);
  }
});

test("two faults at once: both are named in one failure", { skip: NO_PWSH }, () => {
  const out = run([{ id: "two", scenario: box([rule("Relay", { LocalPort: "6837" }), rule("NVDA", { Program: "C:\\NVDA\\nvda.exe", LocalPort: "9999" })], THREE({ Public: { Enabled: "False" } })) }]);
  const message = out.get("two")!.message;
  assert.match(message, /the Public profile is not enabled/);
  assert.match(message, /admits TCP 6837: 'Relay'/);
  assert.match(message, /for NVDA's program: 'NVDA'/);
});

test("controls: with one check removed the script accepts the box that check fails", { skip: NO_PWSH }, () => {
  const controls: Case[] = FAILING.map((c) => ({ id: c.id, scenario: c.scenario, script: without(c.fault) }));
  // The cmdlet that errors, against a script that does not stop at an error: the rule's port filter is then unread, and the box reads as clean.
  // The exemption for Windows' own package rules: without it that rule fails the box, so the exemption is what lets the box pass.
  // A null or empty port is not "Any": a TCP rule with nothing read for its port must not read as a rule for every port.
  controls.push({ id: "empty port", scenario: box([rule("Empty", { LocalPort: "" })]), script: without("F5f") });
  const exemption = without("Fpkg").replace("-and -not $packageRule)", ")");
  assert.ok(!exemption.includes("$packageRule"), "the exemption is gone");
  controls.push({ id: "exemption removed", scenario: box([PACKAGE_RULE]), script: exemption });
  controls.push({ id: "errors ignored", scenario: { ...box(), failing: "Get-NetFirewallPortFilter" }, script: lenient() });
  const out = run(controls);
  const removed = out.get("exemption removed")!;
  assert.equal(removed.ok, false, "with the exemption gone, Windows' own package rule fails the box");
  assert.match(removed.message, /any port for any program.*'Start'/);
  for (const c of controls.filter((c) => c.id !== "exemption removed")) assert.equal(out.get(c.id)!.ok, true, `${c.id} must be accepted once its check is gone: ${out.get(c.id)!.message}`);
  // Each fault's check is a line of its own, so removing one leaves the others standing: a box with a different fault still fails.
  const crossed = run([{ id: "crossed", scenario: box([rule("Relay", { LocalPort: "6837" })]), script: without("F4") }]);
  assert.equal(crossed.get("crossed")!.ok, false, "removing the NVDA program check must not hide a rule for 6837");
});

test("each fault tag marks a line of the script, so a control cannot pass by changing nothing", () => {
  for (const tag of ["Fpkg", "F1", "F2", "F3", "F3any", "F4", "F5b", "F5c", "F5f", "F5err"] as Fault[]) assert.notEqual(without(tag), SCRIPT, tag);
});
