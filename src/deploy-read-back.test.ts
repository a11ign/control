/** A deploy counts a box as read back only when the log shows what it served (A11-846). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { readBackBoxes } from "./deploy-read-back.ts";

const CODE = "d27e9c0806f878a2";
const TRIAL_CODE = "5936b67530156a24";
const SHA = "0123456789012345678901234567890123456789";
const recap = (box: string, ok = 35, failed = 0) => `${box} : ok=${ok} changed=4 unreachable=0 failed=${failed} skipped=0`;
const wrapped = (box: string, served = CODE) => [`ok: [${box}] => `, `    msg: ${box} at ${SHA} serving`, `        ${served} (expected ${CODE})`].join("\n");

test("a wrapped YAML result, a message of several lines and one-line JSON are each read", () => {
  const severalLines = ["ok: [w2] => ", "    msg: |-", "        w2 at Previous HEAD position was abc: trial", "", "        HEAD is now at d27e9c0",
    `        ${SHA} serving ${CODE} (expected ${CODE})`].join("\n");
  const json = `ok: [w3] => {"msg": "w3 at ${SHA} serving ${CODE} (expected ${CODE})"}`;
  const indentedJson = ["ok: [w4] => {", `    "msg": "w4 at HEAD is now at d27e9c0\\n${SHA} serving ${CODE} (expected ${CODE})"`, "}"].join("\n");
  assert.deepEqual(readBackBoxes([wrapped("w1"), severalLines, json, indentedJson].join("\n")), ["w1", "w2", "w3", "w4"]);
});

test("a box serving other code than expected, or with a recap line and no Report, is not read back", () => {
  const otherResult = ["ok: [w2] => ", "    msg: w2 is serving something else"].join("\n");
  const log = [wrapped("w1", TRIAL_CODE), otherResult, "PLAY RECAP *****", recap("w1"), recap("w2"), recap("w3")].join("\n");
  assert.deepEqual(readBackBoxes(log), []);
});

test("another box's Report does not count for the box above it", () => {
  const log = ["ok: [w1] => ", "    msg: deploying", wrapped("w2")].join("\n");
  assert.deepEqual(readBackBoxes(log), ["w2"]);
});

test("a Report of an earlier run in the same journal does not count", () => {
  const log = [wrapped("w1"), "PLAY RECAP *****", recap("w1"), "PLAY [Deploy] *****", "PLAY RECAP *****", recap("w1", 16)].join("\n");
  assert.deepEqual(readBackBoxes(log), []);
});

test("the incident: eleven boxes, one failed at the install, ten with a clean recap and no Report: none is read back", () => {
  const boxes = Array.from({ length: 11 }, (_, i) => `a11y-worker-${i + 2}`);
  const log = ["TASK [Install dependencies] *****", ...boxes.map((box) => `changed: [${box}]`), "PLAY RECAP *****",
    ...boxes.map((box) => recap(box, 16, box === "a11y-worker-9" ? 1 : 0))].join("\n");
  assert.deepEqual(readBackBoxes(log), []);
});

const HERE = dirname(fileURLToPath(import.meta.url));
const HAVE_ANSIBLE = spawnSync("ansible-playbook", ["--version"], { encoding: "utf8" }).status === 0;
const NO_ANSIBLE = "ansible-playbook is not installed on this machine, so the real Report task cannot be run (the control plane has it)";

/** `deploy.yml`'s own `Report` task, run by the real `ansible-playbook` over local hosts with the repository's result format, after a task that fails `failing`. */
function runReportTask({ failing, checkout }: { failing: string; checkout: string }): string {
  const dir = mkdtempSync(join(tmpdir(), "deploy-report-"));
  try {
    const format = readFileSync(join(HERE, "..", "ansible", "ansible.cfg"), "utf8").match(/^callback_result_format = .*$/m)![0];
    writeFileSync(join(dir, "ansible.cfg"), `[defaults]\n${format}\n`);
    writeFileSync(join(dir, "inventory"), "[boxes]\nw1\nw2\nw3\n");
    const report = readFileSync(join(HERE, "..", "ansible", "deploy.yml"), "utf8").match(/^ {2}post_tasks:\n((?: {4}.*\n)+)/m)![1]!;
    writeFileSync(join(dir, "play.yml"), [
      "- hosts: boxes", "  gather_facts: false", "  connection: local", "  any_errors_fatal: true",
      "  vars:", `    served_code: ${CODE}`, `    expected_code: { stdout: ${CODE} }`, `    guest_head: { stdout: ${JSON.stringify(checkout)} }`,
      "  tasks:", "    - name: one box fails", "      ansible.builtin.fail: { msg: the build crashed }", `      when: inventory_hostname == '${failing}'`,
      "  post_tasks:", report,
    ].join("\n"));
    const ran = spawnSync("ansible-playbook", ["-i", join(dir, "inventory"), join(dir, "play.yml")], { encoding: "utf8", cwd: dir,
      env: { ...process.env, ANSIBLE_HOME: join(dir, ".ansible"), ANSIBLE_CONFIG: join(dir, "ansible.cfg"), ANSIBLE_INTERPRETER_PYTHON_FALLBACK: "auto_silent", ANSIBLE_DEPRECATION_WARNINGS: "False" } });
    assert.match(ran.stdout, /PLAY RECAP/, `${ran.stdout}${ran.stderr}`);
    return ran.stdout;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the real Report task's output is read, and a box stopped by another's failure has none", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  for (const checkout of [SHA, `Previous HEAD position was abc: trial\n\nHEAD is now at d27e9c0\n${SHA}`]) {
    assert.deepEqual(readBackBoxes(runReportTask({ failing: "none", checkout })).sort(), ["w1", "w2", "w3"]);
    assert.deepEqual(readBackBoxes(runReportTask({ failing: "w2", checkout })), []);
  }
});
