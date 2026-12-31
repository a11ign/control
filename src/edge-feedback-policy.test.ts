/**
 * EDGE'S FEEDBACK BUTTON IS OFF BY POLICY (A11-1046). On a new profile Edge takes the button off its toolbar and says
 * "Send feedback button removed from toolbar", and every capture starts on a new profile, so the notice lands in the record.
 * `ansible/roles/worker/defaults/main.yml` holds the measurement.
 *
 * Runs what the role runs: the Edge policy task's own script, with the task's own path and the role's own list, against
 * a registry held in memory. Whether Edge then stays quiet was measured on a box; nothing here can show it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

const ROLE = resolve(import.meta.dirname, "../ansible/roles/worker");
const EDGE_KEY = "HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge";
const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "1"]).status === 0;
const SKIP = { skip: hasPwsh ? false : "pwsh is needed to run the task's script here. Not run, and not counted as a pass." };

type PolicyTask = { name: string; "ansible.windows.win_powershell"?: { parameters: { Path: string; Values: string }; script: string } };
const yaml = (file: string) => parse(readFileSync(resolve(ROLE, file), "utf8"), { merge: true });

/** PowerShell resolves a function before a cmdlet, so these four are the whole of the registry the script sees. */
const REGISTRY_STAND_IN = `
$registry = @{}
function Test-Path([string]$LiteralPath) { $registry.ContainsKey($LiteralPath) }
function New-Item([string]$Path, [switch]$Force) { $registry[$Path] = @{} }
function Get-ItemProperty([string]$LiteralPath, [string]$Name) {
  if (-not $registry[$LiteralPath].ContainsKey($Name)) { throw "no value $Name" }
  [pscustomobject]@{ $Name = $registry[$LiteralPath][$Name] }
}
function New-ItemProperty([string]$LiteralPath, [string]$Name, $Value, [string]$PropertyType, [switch]$Force) {
  $registry[$LiteralPath][$Name] = $Value
}
$Ansible = [pscustomobject]@{ CheckMode = $false; Changed = $false }
`;

/** The registry after the role's Edge policy task has run on an empty one. */
function registryAfterEdgePolicyTask(): Record<string, Record<string, number>> {
  const task = (yaml("tasks/policy.yml") as PolicyTask[]).find((t) => t["ansible.windows.win_powershell"]?.parameters.Path === EDGE_KEY);
  assert.ok(task, "the role has a task that writes under Edge's policy key");
  const { parameters, script } = task["ansible.windows.win_powershell"]!;
  assert.equal(parameters.Values, "{{ worker_edge_policy }}", "the task is fed the role's Edge list");
  const values = (yaml("defaults/main.yml") as { worker_edge_policy: object[] }).worker_edge_policy;
  const command = `${REGISTRY_STAND_IN}
$values = $env:A11Y_TEST_VALUES | ConvertFrom-Json
$null = & {
${script}
} -Path $env:A11Y_TEST_PATH -Values $values
ConvertTo-Json -InputObject $registry -Depth 4 -Compress`;
  const ran = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", command], {
    encoding: "utf8", env: { ...process.env, A11Y_TEST_PATH: parameters.Path, A11Y_TEST_VALUES: JSON.stringify(values) },
  });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout);
}

test("the role's Edge policy task writes UserFeedbackAllowed=0 under Edge's policy key", SKIP, () => {
  const written = registryAfterEdgePolicyTask()[EDGE_KEY];
  assert.equal(written?.HideFirstRunExperience, 1, "positive control: the script wrote the list into the stand-in");
  assert.equal(written?.UserFeedbackAllowed, 0);
});
