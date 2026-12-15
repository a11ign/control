/**
 * NO COPILOT APP ON A CAPTURE WORKER (A11-592). A "Copilot" or "Microsoft 365 Copilot" window that holds the foreground is read instead of the page.
 *
 * `tasks/copilot.yml` holds the levers as data: the app names and the policy values. This file holds an INDEPENDENT COPY of each as literals, so a name
 * changed or dropped is what fails here: the module's read-back only proves the box lacks what the role NAMED (the shape `freeze-levers.test.ts` uses).
 * It also holds where the role and the daily `ansible/freeze.yml` run the eviction (`patch-playbook.test.ts` holds the upgrade's). What the module does with the names is
 * `a11y_copilot.Tests.ps1`'s.
 *
 * The YAML is parsed by PyYAML in a subprocess because this package takes no npm dependency (ADR 0012), as `freeze-levers.test.ts` does.
 *
 * EACH CONTROL runs the same predicate on the real file with ONE thing mutated, so the check is shown to fail on the defect.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Yaml = any;

const parse = (relative: string): Yaml => JSON.parse(execFileSync("python3", ["-I", "-c",
  "import sys, json, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))", path(relative)], { encoding: "utf8" }));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const COPILOT: Yaml[] = parse("../../ansible/roles/worker/tasks/copilot.yml");
const MAIN: Yaml[] = parse("../../ansible/roles/worker/tasks/main.yml");
const DEFAULTS = readFileSync(path("../../ansible/roles/worker/defaults/main.yml"), "utf8");
const DAILY: Yaml[] = parse("../../ansible/freeze.yml");

// ---- the independent copy --------------------------------------------------------------------------------------------------------------------------

const APPX_PACKAGES = ["Microsoft.Copilot", "Microsoft.MicrosoftOfficeHub"];
const DESKTOP_APPS = ["Microsoft Copilot"];
const MACHINE_POLICIES = [
  { path: "HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsCopilot", name: "TurnOffWindowsCopilot", value: 1 },
  { path: "HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsAI", name: "RemoveMicrosoftCopilotApp", value: 1 },
];
const USER_POLICIES = [{ path: "HKCU:\\Software\\Policies\\Microsoft\\Windows\\WindowsCopilot", name: "TurnOffWindowsCopilot", value: 1 }];

// ---- the predicates --------------------------------------------------------------------------------------------------------------------------------

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The task that applies `list`: a registry write looping over it, or the module taking it as an option. */
const taskUsing = (block: Yaml, list: string): Yaml => block.block.find((task: Yaml) =>
  task.loop === `{{ ${list} }}` || Object.values(task["a11y.worker.a11y_copilot"] ?? {}).includes(`{{ ${list} }}`));

/** What is wrong with the task file: each list as wanted, applied, and under the right account. */
function leverViolations(tasks: Yaml[]): string[] {
  const [block] = tasks;
  const lists: Array<[string, unknown, boolean]> = [
    ["copilot_appx_packages", APPX_PACKAGES, true], ["copilot_desktop_apps", DESKTOP_APPS, true],
    ["copilot_machine_policies", MACHINE_POLICIES, true], ["copilot_user_policies", USER_POLICIES, false],
  ];
  const wrong = lists.flatMap(([name, wanted, becomed]) => {
    const task = taskUsing(block, name);
    return [
      same(block.vars[name], wanted) ? "" : `${name} is ${JSON.stringify(block.vars[name])}`,
      task ? "" : `no task applies ${name}`,
      !task || Boolean(task.become) === becomed ? "" : `${name} is ${becomed ? "not " : ""}applied with become`,
    ].filter(Boolean);
  });
  return block.become === undefined ? wrong : [...wrong, "become is on the block, so the HKCU value lands in SYSTEM's hive"];
}

/** The module's failure is the read-back, so only an upgrade may carry on past it, and nothing may skip it or rewrite its verdict. */
function failureViolations(tasks: Yaml[]): string[] {
  const eviction = taskUsing(tasks[0], "copilot_appx_packages");
  return [
    ...["when", "failed_when"].filter((key) => key in eviction || key in tasks[0]).map((key) => `the eviction has a ${key}`),
    eviction.ignore_errors === "{{ worker_copilot_report_only | default(false) | bool }}" && !("ignore_errors" in tasks[0])
      ? "" : "a failed eviction is ignored by something other than the upgrade's report-only switch",
  ].filter(Boolean);
}

/** The levers must not move `provisionRevision`, so none is in the file the stamp hashes. */
const inDefaults = (defaults: string) => [...APPX_PACKAGES, ...DESKTOP_APPS, "TurnOffWindowsCopilot", "RemoveMicrosoftCopilotApp", "copilot_"]
  .filter((text) => defaults.includes(text));

/** After the freeze, which stops the Edge updater that installs the Win32 app, and last, so that a box failing it has had every other step. */
function importedLastAfterFreeze(main: Yaml[]): boolean {
  const files = main.map((task) => task["ansible.builtin.import_tasks"]);
  return files.includes("freeze.yml") && files.at(-1) === "copilot.yml";
}

/** The role files the daily play includes, in order: after the freeze for the role's own reason, and never report-only, so a failed read-back is a failure. */
function dailyViolations(plays: Yaml[]): string[] {
  const tasks = plays.flatMap((play) => play.tasks).flatMap((task: Yaml) => task.block ?? [task]);
  const included = tasks.map((task: Yaml) => task["ansible.builtin.include_role"]?.tasks_from).filter(Boolean);
  return [
    same(included, ["freeze.yml", "copilot.yml"]) ? "" : `the daily play includes ${JSON.stringify(included)}`,
    JSON.stringify(plays).includes("worker_copilot_report_only") ? "the daily play only reports a failed eviction" : "",
  ].filter(Boolean);
}

// ---- the tests -------------------------------------------------------------------------------------------------------------------------------------

test("copilot.yml names both AppX packages, the Win32 install and the policy values, and applies each under the right account", () => {
  assert.deepEqual(leverViolations(COPILOT), []);
});

test("control: a name or value changed or dropped, a task gone, or become on the wrong level FAILS", () => {
  const mutated = (change: (block: Yaml) => void) => {
    const copy = clone(COPILOT);
    change(copy[0]);
    return leverViolations(copy).join("|");
  };
  assert.match(mutated((b) => b.vars.copilot_appx_packages.pop()), /copilot_appx_packages is/);
  assert.match(mutated((b) => { b.vars.copilot_desktop_apps = []; }), /copilot_desktop_apps is/);
  assert.match(mutated((b) => { b.vars.copilot_machine_policies[1].value = 0; }), /copilot_machine_policies is/);
  assert.match(mutated((b) => { b.vars.copilot_user_policies[0].name = "Other"; }), /copilot_user_policies is/);
  assert.match(mutated((b) => { b.block = b.block.filter((task: Yaml) => !task["a11y.worker.a11y_copilot"]); }), /no task applies copilot_appx_packages/);
  assert.match(mutated((b) => { delete taskUsing(b, "copilot_appx_packages").become; }), /copilot_appx_packages is not applied with become/);
  assert.match(mutated((b) => { taskUsing(b, "copilot_user_policies").become = true; }), /copilot_user_policies is applied with become/);
  assert.match(mutated((b) => { b.become = true; }), /become is on the block/);
});

test("no Copilot lever is in defaults/main.yml, so provisionRevision does not move", () => {
  assert.deepEqual(inDefaults(DEFAULTS), []);
  assert.deepEqual(inDefaults(`${DEFAULTS}\ncopilot_appx_packages: [Microsoft.Copilot]\n`), ["Microsoft.Copilot", "copilot_"]);
});

test("a failed eviction fails the run, unless the upgrade asked for it to be reported", () => {
  assert.deepEqual(failureViolations(COPILOT), []);
  assert.doesNotMatch(DEFAULTS, /worker_copilot_report_only/, "a default would turn every provision into report-only");
  const mutated = (key: string, value: unknown) => {
    const copy = clone(COPILOT);
    taskUsing(copy[0], "copilot_appx_packages")[key] = value;
    return failureViolations(copy).join("|");
  };
  assert.match(mutated("failed_when", false), /has a failed_when/);
  assert.match(mutated("when", "false"), /has a when/);
  assert.match(mutated("ignore_errors", true), /ignored by something other than/);
});

test("the role evicts last, after the freeze has stopped the Edge updater", () => {
  assert.ok(importedLastAfterFreeze(MAIN));
  const moved = clone(MAIN);
  const [eviction] = moved.splice(-1);
  assert.ok(!importedLastAfterFreeze(moved), "no import at all must be caught");
  moved.unshift(eviction);
  assert.ok(!importedLastAfterFreeze(moved), "an eviction ahead of the freeze must be caught");
});

test("the daily freeze evicts too, after the freeze, and a failed eviction is a failure", () => {
  assert.deepEqual(dailyViolations(DAILY), []);
  const reversed = clone(DAILY);
  reversed[1].tasks.reverse();
  assert.match(dailyViolations(reversed).join("|"), /includes \["copilot.yml","freeze.yml"\]/);
  const reportOnly = clone(DAILY);
  reportOnly[1].vars = { worker_copilot_report_only: true };
  assert.match(dailyViolations(reportOnly).join("|"), /only reports/);
});
