/**
 * `ansible/freeze-schedule.yml` READS THE PATCH WINDOW'S REMOVAL BACK, AND A REMOVAL THAT WORKED MUST PASS (A11-205; A11-604).
 *
 * `systemctl list-unit-files <pattern>` EXITS 1 and prints nothing when no unit file matches (measured on the control plane, systemd 252, 2026-12-15), which is
 * the state wanted: the first live run removed the window, installed both timers and then failed on this read.
 *
 * The play's own two tasks are run by the real `ansible-playbook` on this machine, with a stand-in `systemctl`. The tasks that stop and delete units are not run.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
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

const READ_BACK = ["Read the timers back", "Read the patch window's unit files back", "No patch window is left"];

/** The removal play's read-back, run where `systemctl list-unit-files` answers as `unitFiles` does. */
function readBack(unitFiles: string): { status: number | null; out: string } {
  const removal = PLAYS.find((play) => play.name === "Remove the patch window from the control plane");
  const tasks = removal.tasks.filter((task: Yaml) => READ_BACK.includes(task.name));
  assert.equal(tasks.length, READ_BACK.length, "positive control: the read-back tasks are all there");
  const dir = mkdtempSync(join(tmpdir(), "freeze-schedule-"));
  writeFileSync(join(dir, "play.json"), JSON.stringify([{ hosts: "localhost", gather_facts: false, tasks }]));
  writeFileSync(join(dir, "ansible.cfg"), "[defaults]\nlocalhost_warning = False\n");
  writeFileSync(join(dir, "systemctl"), `#!/bin/sh\ncase "$1" in list-unit-files) ${unitFiles} ;; esac\n`);
  chmodSync(join(dir, "systemctl"), 0o755);
  const result = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", join(dir, "play.json")], {
    encoding: "utf8", env: { ...process.env, ANSIBLE_CONFIG: join(dir, "ansible.cfg"), ANSIBLE_NOCOLOR: "1", PATH: `${dir}:${process.env.PATH}` } });
  return { status: result.status, out: `${result.stdout}\n${result.stderr}` };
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
