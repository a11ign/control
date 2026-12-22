/**
 * A11-834: DIRECTLY BEFORE `shutdown.exe`, `sleep.yml` ASKS WHETHER A QUEUED JOB WANTS THE BOX. The play's own tasks up to the shutdown are run by the real
 * `ansible-playbook` on this machine, with a stand-in for `/health` and for `shutdown.exe`, and the real `awaited.ts` over a real ledger.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LeaseLedger } from "./ledger.ts";
import { ledgerPathIn } from "./paths.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Yaml = any;
const PLAYS: Yaml[] = JSON.parse(execFileSync("python3", ["-I", "-c",
  "import sys, json, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))",
  fileURLToPath(new URL("../../ansible/sleep.yml", import.meta.url))], { encoding: "utf8" }));

const HAVE_ANSIBLE = spawnSync("ansible-playbook", ["--version"], { encoding: "utf8" }).status === 0;
const SKIP = { skip: HAVE_ANSIBLE ? false : "ansible-playbook is not installed on this machine, so the play cannot be run (the control plane has it)" };
const AWAITED = fileURLToPath(new URL("./awaited.ts", import.meta.url));
const LOADER = ["--experimental-strip-types"];

type Queue = "a waiter named it" | "a count waiter" | "a waiter for another box" | "empty" | "unreadable";

/** The play up to its shutdown, on one box that `/health` calls idle. */
function sleep(queue: Queue, { ask = true, script = AWAITED }: { ask?: boolean; script?: string } = {}): { shutDown: boolean; status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "sleep-awaited-"));
  try {
    const ledger = new LeaseLedger(ledgerPathIn(dir));
    const want = queue === "a count waiter" ? { count: 1 } : { named: [queue === "a waiter named it" ? "box-1" : "box-9"] };
    if (queue === "unreadable") writeFileSync(ledger.path, "{ not json");
    else if (queue !== "empty") ledger.enqueue({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "j", want, enqueuedAt: 1, ttlMs: 600_000 });
    // Auto-off's own lease is live while the play runs, and is not a reason to stay up.
    if (queue === "empty") ledger.tryTake({ id: "off", holder: "fleet-auto-off:t", kind: "maintain", label: "fleet-auto-off", boxes: ["box-1"], ttlMs: 600_000 });

    const play = PLAYS[0];
    const marker = join(dir, "shut-down");
    const upTo = play.tasks.findIndex((task: Yaml) => task.name === "Shut it down");
    const tasks = play.tasks.slice(0, upTo + 1);
    tasks[0] = { name: "What is it doing right now", "ansible.builtin.set_fact": { state: { status: 200, json: { busy: false } } } };
    tasks[upTo] = { name: "Shut it down", "ansible.builtin.command": `touch ${marker}`, delegate_to: "localhost", when: tasks[upTo].when };
    writeFileSync(join(dir, "play.json"), JSON.stringify([{ hosts: "all", gather_facts: false, tasks }]));
    writeFileSync(join(dir, "ansible.cfg"), "[defaults]\nlocalhost_warning = False\n");
    const extra = ask ? ["-e", JSON.stringify({ a11y_awaited_command: [process.execPath, ...LOADER, script] })] : [];
    const result = spawnSync("ansible-playbook", ["-i", "box-1,", "-c", "local", join(dir, "play.json"), ...extra], {
      encoding: "utf8", env: { ...process.env, A11Y_FLEET_LEASES_DIR: dir, ANSIBLE_CONFIG: join(dir, "ansible.cfg"), ANSIBLE_NOCOLOR: "1" } });
    return { shutDown: existsSync(marker), status: result.status, out: `${result.stdout}\n${result.stderr}` };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a box a queued job wants is left up, and the play says so with the mark auto-off reads", SKIP, () => {
  for (const queue of ["a waiter named it", "a count waiter"] as const) {
    const { shutDown, status, out } = sleep(queue);
    assert.equal(shutDown, false, `${queue}: ${out}`);
    assert.notEqual(status, 0);
    assert.match(out, /A11Y-BOX-AWAITED: box-1 is left up\. box-1 is wanted by fleet-jobs:j/);
  }
});

test("a box nobody waits for is shut down, auto-off's own lease on it notwithstanding", SKIP, () => {
  for (const queue of ["empty", "a waiter for another box"] as const) {
    const { shutDown, status, out } = sleep(queue);
    assert.equal(shutDown, true, `${queue}: ${out}`);
    assert.equal(status, 0, out);
  }
});

test("a ledger that cannot be read leaves the box up", SKIP, () => {
  const { shutDown, out } = sleep("unreadable");
  assert.equal(shutDown, false, out);
  assert.match(out, /A11Y-BOX-AWAITED: .*unreadable/);
});

test("without the command, a person's `fleet:sleep` shuts the box down as before, whoever waits", SKIP, () => {
  const { shutDown, out } = sleep("a waiter named it", { ask: false });
  assert.equal(shutDown, true, out);
});

test("a check that cannot run leaves the box up, without the mark that reads as a job wanting it", SKIP, () => {
  const { shutDown, status, out } = sleep("empty", { script: `${AWAITED}.absent` });
  assert.equal(shutDown, false, out);
  assert.notEqual(status, 0);
  assert.match(out, /the queue could not be asked/);
  assert.doesNotMatch(out, /A11Y-BOX-AWAITED/);
});
