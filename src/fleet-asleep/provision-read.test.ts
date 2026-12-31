/**
 * A11-1174: WHAT PROVISIONING SAYS ABOUT A BOX'S WAKE PROOF, FROM CONTROL'S OWN CHECKOUT.
 *
 * The role's two shipped tasks, taken out of `bespoke.yml` by name and run by the real `ansible-playbook` on local hosts, in a scratch
 * checkout laid out as control's. Only the loader's path is changed: `/opt/a11y-tsx` exists on the control machine alone.
 * Where Ansible is absent the tests say so by name rather than pass.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { DEFAULT_PROOF_PATH } from "../fleet-wake.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const NO_ANSIBLE = spawnSync("ansible-playbook", ["--version"]).status === 0 ? false
  : "ansible-playbook is not installed on this machine, so the role's tasks cannot be run";
const TSX = createRequire(join(REPO, "package.json")).resolve("tsx/esm");
const READ = "Read the wake-proof ledger that fleet:wake writes (#3227)";
const SAY = "Say what the wake arming proved, and what it did not";

const scratch: string[] = [];
after(() => { for (const dir of scratch) rmSync(dir, { recursive: true, force: true }); });

type Task = { name: string; "ansible.builtin.command"?: { argv: string[] } };

/** The two tasks as they ship, with the control machine's loader swapped for this repository's. */
function wakeTasks(node = "node"): Task[] {
  const all = parse(readFileSync(join(REPO, "ansible/roles/worker/tasks/bespoke.yml"), "utf8")) as Task[];
  const tasks = [READ, SAY].map((name) => all.find((task) => task.name === name)!);
  const argv = tasks[0]["ansible.builtin.command"]!.argv;
  const loader = argv.indexOf("--import") + 1;
  assert.ok(argv[loader]?.startsWith("/opt/a11y-tsx/"), "the read names the control machine's loader");
  argv[loader] = TSX;
  argv[0] = node;
  return tasks;
}

type Laid = { ledger?: string; withModule?: boolean; check?: boolean; ledgerIsFolder?: boolean; node?: string };

/** A provision of two boxes from a scratch checkout: what it said of each, and its recap. */
function provision({ ledger, withModule = true, check = false, ledgerIsFolder = false, node }: Laid) {
  const dir = mkdtempSync(join(tmpdir(), "provision-read-"));
  scratch.push(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  mkdirSync(join(dir, "ansible"));
  if (withModule) cpSync(join(REPO, "src/fleet-asleep/asleep.ts"), join(dir, "src/fleet-asleep/asleep.ts"), { recursive: true });
  // Where the writer of the ledger puts it below the checkout, so the play and its writer cannot name different files.
  const path = join(dir, relative(CONTROL_PLANE_CHECKOUT_PATH, DEFAULT_PROOF_PATH));
  mkdirSync(ledgerIsFolder ? path : dirname(path), { recursive: true });
  if (ledger !== undefined) writeFileSync(path, ledger);
  writeFileSync(join(dir, "ansible/play.yml"), stringify([{ hosts: "all", gather_facts: false, any_errors_fatal: true, tasks: wakeTasks(node) }]));
  const local = { ansible_connection: "local" };
  writeFileSync(join(dir, "ansible/inventory.json"), JSON.stringify({ all: { hosts: { "a11y-worker-2": local, "a11y-worker-3": local } } }));
  writeFileSync(join(dir, "ansible/ansible.cfg"), "[defaults]\nlocalhost_warning = False\n");
  const result = spawnSync("ansible-playbook", ["-i", "inventory.json", ...(check ? ["--check"] : []), "play.yml"], {
    cwd: join(dir, "ansible"), encoding: "utf8",
    env: { ...process.env, ANSIBLE_CONFIG: join(dir, "ansible/ansible.cfg"), ANSIBLE_NOCOLOR: "1", ANSIBLE_HOME: join(dir, ".ansible"), ANSIBLE_REMOTE_TMP: join(dir, ".ansible/tmp") },
  });
  const out = `${result.stdout}${result.stderr}`;
  const said = (box: string) => new RegExp(`"msg": "${box} wake-armed, (.*)"`).exec(out)?.[1] ?? assert.fail(out);
  const ignored = [...out.matchAll(/ignored=(\d+)/g)].reduce((sum, [, count]) => sum + Number(count), 0);
  return { status: result.status, out, two: said("a11y-worker-2"), three: said("a11y-worker-3"), ignored };
}

const PROVEN_AT = Date.UTC(2026, 11, 30, 4, 5, 6);
const LEDGER = JSON.stringify({ provenAt: { "a11y-worker-2": PROVEN_AT } });

for (const check of [false, true]) {
  test(`a box the ledger holds is PROVEN with its time, and one it does not is UNPROVEN${check ? ", under --check too" : ""}`, { skip: NO_ANSIBLE }, () => {
    const run = provision({ ledger: LEDGER, check });
    assert.equal(run.status, 0, run.out);
    assert.equal(run.two, "PROVEN: last cycled by fleet:wake at 2026-12-30T04:05:06Z");
    assert.match(run.three, /^UNPROVEN -- /);
    assert.equal(run.ignored, 0);
  });
}

test("no ledger file yet is an empty ledger: every box is UNPROVEN and nothing failed", { skip: NO_ANSIBLE }, () => {
  const run = provision({});
  assert.equal(run.status, 0, run.out);
  assert.match(run.two, /^UNPROVEN -- /);
  assert.match(run.three, /^UNPROVEN -- /);
  assert.equal(run.ignored, 0);
});

const UNREAD = "proof UNREAD -- the wake-proof ledger could not be read, so this says nothing about the box: ";
for (const [fault, given, reason] of [
  ["text that is not JSON", { ledger: "{oops" }, /^Error: runs\/fleet-wake-proof\.json is not a wake-proof ledger$/],
  ["a ledger with no proofs in it", { ledger: '{"provenAt": null}' }, /^Error: .* is not a wake-proof ledger$/],
  ["a reader that is not in the checkout", { ledger: LEDGER, withModule: false }, /^Error \[ERR_MODULE_NOT_FOUND\]: .*asleep\.ts/],
] as const) {
  test(`${fault}: every box is UNREAD with the reason, none is UNPROVEN, and the play carries on`, { skip: NO_ANSIBLE }, () => {
    const run = provision(given);
    assert.equal(run.status, 0, run.out);
    for (const said of [run.two, run.three]) {
      assert.ok(said.startsWith(UNREAD), said);
      assert.match(said.slice(UNREAD.length), reason);
    }
    assert.equal(run.ignored, 1);
  });
}

test("a ledger that is there and cannot be read is UNREAD, not absent", { skip: NO_ANSIBLE }, () => {
  // A folder where the file belongs: the read fails with something other than "no such file", for root too.
  const run = provision({ ledgerIsFolder: true });
  assert.ok(run.two.startsWith(`${UNREAD}Error: EISDIR`), run.two);
  assert.equal(run.ignored, 1);
});

test("where Node never ran there is no Error line, and the reason is what Ansible said", { skip: NO_ANSIBLE }, () => {
  const run = provision({ ledger: LEDGER, node: "no-such-node" });
  assert.equal(run.status, 0, run.out);
  assert.ok(run.two.startsWith(UNREAD), run.two);
  assert.equal(run.two.slice(UNREAD.length), "Error executing command.");
});
