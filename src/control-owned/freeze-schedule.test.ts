/**
 * `ansible/freeze-schedule.yml` READS THE PATCH WINDOW'S REMOVAL BACK, AND A REMOVAL THAT WORKED MUST PASS (A11-205; A11-604).
 *
 * `systemctl list-unit-files <pattern>` EXITS 1 and prints nothing when no unit file matches (measured on the control plane, systemd 252, 2026-12-15), which is
 * the state wanted: the first live run removed the window, installed both timers and then failed on this read.
 *
 * A unit that had failed also stays in `systemctl --failed`, as not-found, after its file is gone, and that list is where a failed freeze is looked for.
 *
 * The play's own tasks are run by the real `ansible-playbook` on this machine, with a stand-in `systemctl`. The tasks that stop and delete units are not run.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Yaml = any;
const PLAYS: Yaml[] = JSON.parse(execFileSync("python3", ["-I", "-c",
  "import sys, json, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))",
  fileURLToPath(new URL("../../ansible/freeze-schedule.yml", import.meta.url))], { encoding: "utf8" }));

const HAVE_ANSIBLE = spawnSync("ansible-playbook", ["--version"], { encoding: "utf8" }).status === 0;
const NO_ANSIBLE = "ansible-playbook is not installed on this machine, so the play cannot be run (the control plane has it)";

const AFTER_REMOVAL = ["Clear the removed units' failed state", "Read the timers back", "Read the patch window's unit files back", "No patch window is left"];

/** What the removal play does after it deleted the files, run where `systemctl list-unit-files` answers as `unitFiles` does. */
function readBack(unitFiles: string): { status: number | null; out: string; calls: string[] } {
  const removal = PLAYS.find((play) => play.name === "Remove the patch window from the control plane");
  const tasks = removal.tasks.filter((task: Yaml) => AFTER_REMOVAL.includes(task.name));
  assert.equal(tasks.length, AFTER_REMOVAL.length, "positive control: the tasks are all there");
  const dir = mkdtempSync(join(tmpdir(), "freeze-schedule-"));
  writeFileSync(join(dir, "play.json"), JSON.stringify([{ hosts: "localhost", gather_facts: false, vars: removal.vars, tasks }]));
  writeFileSync(join(dir, "ansible.cfg"), "[defaults]\nlocalhost_warning = False\n");
  writeFileSync(join(dir, "systemctl"), `#!/bin/sh\necho "$*" >> "$0.calls"\ncase "$1" in list-unit-files) ${unitFiles} ;; reset-failed) echo 'Unit not loaded.' >&2; exit 1 ;; esac\n`);
  chmodSync(join(dir, "systemctl"), 0o755);
  const result = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", join(dir, "play.json")], {
    encoding: "utf8", env: { ...process.env, ANSIBLE_CONFIG: join(dir, "ansible.cfg"), ANSIBLE_NOCOLOR: "1", PATH: `${dir}:${process.env.PATH}` } });
  return { status: result.status, out: `${result.stdout}\n${result.stderr}`, calls: readFileSync(join(dir, "systemctl.calls"), "utf8").split("\n") };
}

test("no patch-window unit file, which systemctl answers with exit 1 and nothing, passes", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out } = readBack("exit 1");
  assert.equal(status, 0, out);
});

test("control: a unit file that is left, or a read that failed, FAILS", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const left = readBack("echo 'a11y-fleet-patch-window.timer enabled enabled'");
  assert.notEqual(left.status, 0, left.out);
  const unread = readBack("echo 'Failed to connect to bus' >&2; exit 1");
  assert.notEqual(unread.status, 0, unread.out);
});

test("each removed unit's failed state is cleared, and a unit with none to clear does not fail the play", { skip: HAVE_ANSIBLE ? false : NO_ANSIBLE }, () => {
  const { status, out, calls } = readBack("exit 1");
  assert.equal(status, 0, out);
  for (const unit of ["a11y-fleet-patch-window.timer", "a11y-fleet-patch-window.service"]) {
    assert.ok(calls.includes(`reset-failed ${unit}`), `${unit}: ${calls.join(" | ")}`);
  }
});
