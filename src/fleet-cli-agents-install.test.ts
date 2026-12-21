/**
 * THE AGENTS HOST'S `fleet` COMMAND (A11-734): the play that keeps it on control's ref, and the CLI it installs.
 *
 * The host's checkout was placed by hand in October and never moved, so it answered `usage: fleet job status|wait|cancel|list|fetch` to `fleet job agreement`. The play is how it
 * stays current; the second half of this file runs the CLI in this checkout the way the play's read-back runs it on the host.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = new URL("../", import.meta.url);
const PLAY = readFileSync(new URL("ansible/fleet-cli-agents-install.yml", ROOT), "utf8");
const TASKS = PLAY.replace(/^\s*#.*$/gm, "");
const CLI = new URL("src/fleet-jobs/cli.ts", ROOT).pathname;

const fleet = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, A11Y_CONTROL_HOST: "", A11Y_PVE_KEY: "" } });

test("the play runs on the agents host itself, over a local connection", () => {
  assert.match(TASKS, /hosts: localhost\n\s+connection: local/);
});

test("the checkout defaults to ~/.agent-org/fleet-cli at ref main, and the wrapper stays at ~/.local/bin/fleet", () => {
  assert.match(TASKS, /fleet_cli_ref: main/);
  assert.match(TASKS, /fleet_cli_dir: "\{\{ lookup\('ansible\.builtin\.env', 'HOME'\) \}\}\/\.agent-org\/fleet-cli"/);
  assert.match(TASKS, /fleet_cli_wrapper: "\{\{ lookup\('ansible\.builtin\.env', 'HOME'\) \}\}\/\.local\/bin\/fleet"/);
});

test("it moves the checkout to the fetched commit, detached, and never pulls", () => {
  assert.match(TASKS, /'fetch', '--force', 'origin', fleet_cli_ref/);
  assert.match(TASKS, /'checkout', '--detach', fleet_cli_target\.stdout \| trim/);
  assert.match(TASKS, /'branch', '--force', fleet_cli_ref/);
  assert.ok(!/'pull'|\bgit pull\b|'merge'/.test(TASKS), "a pull can stop on a merge; the checkout is an appliance");
});

test("its git calls disable repository hooks, because this checkout is an appliance too", () => {
  assert.match(TASKS, /fleet_cli_git: \[git, -c, core\.hooksPath=a11y-no-hooks, -C/);
});

test("it installs the lockfile alone, with no install script", () => {
  assert.match(TASKS, /--frozen-lockfile, --ignore-scripts/);
  const argvs = [...TASKS.matchAll(/^\s*argv: (.*)$/gm)].map((match) => match[1]!);
  assert.deepEqual(argvs.filter((argv) => /\bnpm\b|\bnpx\b|pnpm, (add|dlx|update)/.test(argv)), [], "nothing installs but the lockfile");
});

test("it writes the two-line wrapper the host has always had", () => {
  assert.match(TASKS, /dest: "\{\{ fleet_cli_wrapper \}\}"/);
  assert.match(PLAY, /^\s+#!\/bin\/sh\n\s+#[^\n]*\n\s+exec node "\$HOME\/\.agent-org\/fleet-cli\/src\/fleet-jobs\/cli\.ts" "\$@"$/m);
});

test("it reads back `fleet job agreement` against exit 2 and the `needs --dir` text, and `fleet lease list --json` as JSON", () => {
  assert.match(TASKS, /argv: \["\{\{ fleet_cli_wrapper \}\}", job, agreement\]/);
  assert.match(TASKS, /fleet_cli_agreement\.rc == 2/);
  assert.match(TASKS, /'fleet job agreement needs --dir' in fleet_cli_agreement\.stderr/);
  assert.match(TASKS, /argv: \["\{\{ fleet_cli_wrapper \}\}", lease, list, --json\]/);
  assert.match(TASKS, /fleet_cli_leases\.stdout \| from_json is mapping/);
});

test("when the read-back fails it moves the checkout back to the recorded commit and fails naming both", () => {
  const rescue = TASKS.slice(TASKS.indexOf("rescue:"));
  assert.match(rescue, /'checkout', '--detach', fleet_cli_before\.stdout \| trim/);
  assert.match(rescue, /'branch', '--force', fleet_cli_ref, fleet_cli_before\.stdout \| trim/, "the local branch goes back too");
  assert.match(rescue, /--frozen-lockfile, --ignore-scripts/, "the old commit gets its own lockfile's dependencies back");
  assert.match(rescue, /ansible\.builtin\.fail:/);
  assert.match(rescue, /fleet_cli_target\.stdout \| trim/);
  assert.match(rescue, /fleet_cli_before\.stdout \| trim/);
  assert.ok(TASKS.indexOf("block:") < TASKS.indexOf("--frozen-lockfile") && TASKS.indexOf("--frozen-lockfile") < TASKS.indexOf("rescue:"), "the install and both read-backs sit inside the block the rescue covers");
});

test("the CLI lists `agreement` in its usage line, the line the host's old CLI answered without it", () => {
  const result = fleet("job", "nonsense", "fj-20261219T052956Z-25f83f");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^usage: fleet job [^\n]*\bagreement\b/);
});

test("`fleet job agreement` with no --dir exits 2 and says `needs --dir`, the play's read-back", () => {
  const result = fleet("job", "agreement");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /fleet job agreement needs --dir/);
});

test("the read-back runs `fleet status --json`: the usage line fails the play, a good answer needs a boxAlerts list, any other refusal is shown (A11-784)", () => {
  assert.match(TASKS, /argv: \["\{\{ fleet_cli_wrapper \}\}", status, --json\]/);
  assert.match(TASKS, /"'usage: fleet' not in fleet_cli_status\.stderr"/);
  assert.match(TASKS, /fleet_cli_status\.rc != 0 or \(\(fleet_cli_status\.stdout \| from_json\)\.boxAlerts is sequence/);
  const status = TASKS.slice(TASKS.indexOf("fleet_cli_status\n"), TASKS.indexOf("rescue:"));
  assert.match(status, /failed_when: false/, "a non-zero exit is read by the assertion, not failed by the command");
});

test("the CLI carries `fleet status`: it is not the usage line, and a control plane that cannot be reached is said first on stderr", () => {
  const status = fleet("status", "--json");
  assert.ok(!status.stderr.includes("usage: fleet capture submit"), status.stderr);
  assert.notEqual(status.status, 0);
  assert.equal(status.stdout, "");
  assert.equal(status.status, 1);
  assert.match(status.stderr.split("\n")[0]!, /A11Y_CONTROL_HOST/);
});

/** The play's own `that` for the status read-back, evaluated by Ansible against a given answer: true when the assertion holds. */
function readBackHolds(status: { rc: number; stderr: string; stdout: string }): boolean {
  const conditions = [...TASKS.slice(TASKS.indexOf("It carries the status command")).matchAll(/^\s+- (.+)$/gm)].slice(0, 2).map((match) => match[1]!.replace(/^"(.*)"$/, "$1"));
  const dir = mkdtempSync(join(tmpdir(), "fleet-readback-"));
  try {
    const playbook = join(dir, "p.yml");
    writeFileSync(playbook, JSON.stringify([{ hosts: "localhost", connection: "local", gather_facts: false, vars: { fleet_cli_status: status },
      tasks: [{ name: "assert", "ansible.builtin.assert": { that: conditions } }] }]));
    const run = spawnSync("ansible-playbook", [playbook], { encoding: "utf8", env: { ...process.env, ANSIBLE_LOCAL_TEMP: join(dir, "tmp"), ANSIBLE_HOME: dir, HOME: dir } });
    return run.status === 0;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const hasAnsible = spawnSync("ansible-playbook", ["--version"]).status === 0;

test("the read-back assertion, run by Ansible: a list passes, a string, mapping, number or missing boxAlerts fails, and the usage line fails", { skip: !hasAnsible && "ansible-playbook is not installed" }, () => {
  const answer = (boxAlerts: unknown) => ({ rc: 0, stderr: "", stdout: JSON.stringify({ boxAlerts }) });
  assert.equal(readBackHolds(answer([])), true);
  assert.equal(readBackHolds(answer([{ box: "a11y-worker-2" }])), true);
  for (const bad of ["bad", { a: 1 }, 3, null]) assert.equal(readBackHolds(answer(bad)), false, JSON.stringify(bad));
  assert.equal(readBackHolds({ rc: 0, stderr: "", stdout: "{}" }), false);
  assert.equal(readBackHolds({ rc: 2, stderr: "usage: fleet capture submit ...", stdout: "" }), false);
  assert.equal(readBackHolds({ rc: 1, stderr: "the box record is 30 h old", stdout: "" }), true, "another refusal is shown, not failed");
});
