/**
 * A11-1248: `fleet:stop` ends one hung fleet play and nothing else. The REAL `ansible/fleet-stop.yml` is run by the real `ansible-playbook` over a local
 * stand-in for the control plane, with a stand-in `systemctl` and `journalctl` that write down what they were asked.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PLAYBOOKS } from "./fleet-playbook.ts";

const ANSIBLE = fileURLToPath(new URL("../ansible/", import.meta.url));
const skip = spawnSync("ansible-playbook", ["--version"]).status === 0 ? false : "ansible-playbook is not installed on this machine";
const INVOCATION = "0123456789abcdef0123456789abcdef";

const RUNNING = ["ActiveState=active", "SubState=running", "Description=a11y-deploy:trial:2026-12-28T00:00:00.000Z:a11y-worker-3",
  "ExecMainStartTimestamp=Mon 2026-12-28 00:00:00 UTC", `InvocationID=${INVOCATION}`];
const ENDED = ["ActiveState=active", "SubState=exited", "Description=x", "ExecMainStartTimestamp=x", `InvocationID=${INVOCATION}`];

/** `stays`: the unit is still running after the stop. */
function stop(extraVars: string[], { before = RUNNING, stays = false }: { before?: string[]; stays?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fleet-stop-"));
  try {
    cpSync(join(ANSIBLE, "fleet-stop.yml"), join(dir, "fleet-stop.yml"));
    cpSync(join(ANSIBLE, "tasks"), join(dir, "tasks"), { recursive: true });
    writeFileSync(join(dir, "inventory"), "[a11y_control]\nlocalhost ansible_connection=local\n");
    writeFileSync(join(dir, "ansible.cfg"), "[defaults]\n");
    writeFileSync(join(dir, "before"), `${before.join("\n")}\n`);
    writeFileSync(join(dir, "after"), `${(stays ? before : ["ActiveState=inactive", "SubState=dead"]).join("\n")}\n`);
    mkdirSync(join(dir, "bin"));
    const standIn = (name: string, body: string) => {
      writeFileSync(join(dir, "bin", name), `#!/bin/sh\necho "${name} $*" >> '${dir}/calls'\n${body}\n`);
      chmodSync(join(dir, "bin", name), 0o755);
    };
    standIn("systemctl", `case "$1" in show) if [ -e '${dir}/stopped' ]; then cat '${dir}/after'; else cat '${dir}/before'; fi;; stop) touch '${dir}/stopped';; esac`);
    standIn("journalctl", "echo 'TASK [the step it hangs in]'");
    const ran = spawnSync("ansible-playbook", ["-i", join(dir, "inventory"), join(dir, "fleet-stop.yml"), ...extraVars.flatMap((v) => ["-e", v])], { encoding: "utf8", cwd: dir,
      env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env["PATH"]}`, A11Y_PVE_KEY: "unused", ANSIBLE_CONFIG: join(dir, "ansible.cfg"), ANSIBLE_NOCOLOR: "1",
        ANSIBLE_HOME: join(dir, ".ansible"), ANSIBLE_REMOTE_TMP: join(dir, ".ansible", "tmp"), ANSIBLE_LOCALHOST_WARNING: "false" } });
    const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : [];
    return { status: ran.status, out: `${ran.stdout}${ran.stderr}`, calls, stops: calls.filter((call) => call.startsWith("systemctl stop")) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

for (const unit of ["a11y-fleet-provision-role", "a11y-fleet-deploy-mab12-7f"]) {
  test(`a running ${unit} is shown, stopped and read back`, { skip }, () => {
    const ran = stop([`unit=${unit}`]);
    assert.equal(ran.status, 0, ran.out);
    assert.deepEqual(ran.stops, [`systemctl stop ${unit}`]);
    assert.deepEqual(ran.calls.map((call) => call.split(" ").slice(0, 2).join(" ")), ["systemctl show", `journalctl _SYSTEMD_INVOCATION_ID=${INVOCATION}`, "systemctl stop", "systemctl show"]);
    for (const said of [/a11y-deploy:trial:2026-12-28T00:00:00\.000Z:a11y-worker-3/, /running since Mon 2026-12-28 00:00:00 UTC/, /the step it hangs in/, /may have been left mid-reboot/]) {
      assert.match(ran.out, said);
    }
  });
}

test("a unit that is stopping or starting is still in progress, and is stopped", { skip }, () => {
  for (const active of ["activating", "deactivating", "reloading"]) {
    const ran = stop(["unit=a11y-fleet-deploy"], { before: [`ActiveState=${active}`, "SubState=start"] });
    assert.equal(ran.stops.length, 1, ran.out);
  }
});

test("a unit that has ended is refused and said for what it is, with no stop sent", { skip }, () => {
  for (const before of [ENDED, ["ActiveState=inactive", "SubState=dead"], ["ActiveState=failed", "SubState=failed"]]) {
    const ran = stop(["unit=a11y-fleet-deploy"], { before });
    assert.equal(ran.status, 2, ran.out);
    assert.deepEqual(ran.stops, []);
    assert.match(ran.out, new RegExp(`a11y-fleet-deploy is ${before[0]}.*not in progress`));
  }
});

test("anything but one exact unit of a play is refused before systemd is asked", { skip }, () => {
  for (const vars of [[], ["unit=a11y-fleet-jobs"], ["unit=a11y-fleet-freeze-daily"], ["unit=a11y-fleet-*"], ["unit=a11y-fleet-deploy-*"], ["unit=a11y-fleet-deploy.service"], ["unit=deploy"]]) {
    const ran = stop(vars);
    assert.equal(ran.status, 2, `${vars}: ${ran.out}`);
    assert.deepEqual(ran.calls, [], String(vars));
  }
});

test("a unit still in progress after the stop fails the play", { skip }, () => {
  const ran = stop(["unit=a11y-fleet-deploy"], { stays: true });
  assert.equal(ran.status, 2, ran.out);
  assert.equal(ran.stops.length, 1);
  assert.match(ran.out, /Do not assume it\s+stopped/);
  assert.match(ran.out, /box may have been left mid-reboot/);
  assert.match(ran.out, /run the same fleet command\s+again/);
});

test("the play stops the units of exactly the plays the wrapper starts", () => {
  const list = /^ {4}fleet_stop_plays: (\[.*\])$/m.exec(readFileSync(join(ANSIBLE, "fleet-stop.yml"), "utf8"));
  assert.deepEqual(JSON.parse(list![1]!), PLAYBOOKS.map((play) => play.replace(/\.yml$/, "")));
});
