// no-token: gh -- the gates are driven with the inventory and the fleet status injected; ansible-playbook runs over local connections.
/**
 * A11-1180: a run over the whole fleet leaves the parked boxes out by itself. The play's own selection is what is run: the command `startPlaybookUnit` builds
 * is given to the real `ansible-playbook` over an invented inventory.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildPinFleet, linkGateFor, patchPlan, patchRefusal, preflightBehindGates, startPlaybookUnit, type GatedRun } from "../fleet-playbook.ts";
import { readAfterUpgrade, closingRefusal } from "../fleet-upgrade.ts";
import { leaveOutExtraVars } from "../fleet-parked.ts";
import { wakeNamed } from "../fleet-deploy-runs/wake-named.ts";

const ANSIBLE = resolve(import.meta.dirname, "../../ansible");
const PARKED = [2, 3];
const BOXES = [2, 3, 4, 5, 6];
const NAME = (n: number) => `a11y-worker-${n}`;
const SINCE = "parked since 2026-12-22: no answer to Wake on LAN";
const inventory = ["all:", "  children:", "    a11y_workers:", "      hosts:",
  ...BOXES.flatMap((n) => [`        ${NAME(n)}:`, `          ansible_host: 192.0.2.${n}`,
    ...(PARKED.includes(n) ? ['          a11y_parked: "2026-12-22: no answer to Wake on LAN"'] : [])])].join("\n") + "\n";
const PLAYS = ["provision-role.yml", "patch.yml", "deploy.yml"];
const WHOLE = [undefined, "a11y_workers"];

const gate = (chosen: string, limitFlag?: string, { argv = [] as string[], off = [] as number[], asked = [] as string[] } = {}) => linkGateFor({
  chosen, limitFlag, argv, ansibleCfgText: readFileSync(resolve(ANSIBLE, "ansible.cfg"), "utf8"),
  groupVarsText: readFileSync(resolve(ANSIBLE, "group_vars/a11y_workers.yml"), "utf8"), readInventories: () => [{ path: "/etc/a11ign/inventory.yml", text: inventory }],
  status: async ({ workers }) => {
    const names = workers().map(({ name }) => name);
    asked.push(...names);
    const silent = [...PARKED, ...off].map(NAME).filter((name) => names.includes(name));
    return { linkLayer: { lines: [], gate: { hold: silent.length > 0, off: silent, unknown: [] } } };
  },
});

/** The `ansible-playbook` arguments the wrapper gives the unit, for a run that leaves out what `leaveOut` names. */
function wrapperArgs(chosen: string, leaveOut: string[], limitFlag?: string): string[] {
  let command = "";
  startPlaybookUnit({ chosen, limitFlag, serialFlag: "0", allowEdgeDowngrade: false, apply: false, displayMode: undefined, layerCommits: {},
    aim: { addresses: {}, workers: [] }, startedAt: "2026-12-31T00:00:00Z", leaveOut },
  { ssh: (sent) => { command = sent; return ""; }, declaredCore: () => "c".repeat(40) });
  const played = command.slice(command.indexOf(`ansible-playbook ${chosen}`));
  return played.slice("ansible-playbook ".length).split("'")[0].trim().split(/\s+/);
}

const HAVE_ANSIBLE = spawnSync("ansible-playbook", ["--version"]).status === 0;
const ansible = { skip: HAVE_ANSIBLE ? false : "ansible-playbook is not installed on this machine, so the selection cannot be run" };

/** `ansible-playbook` over the invented boxes: local connections, and `unreachable` ones over ssh to a closed port. */
function play(playbook: string, args: string[], { unreachable = [] as number[], cwd = "" } = {}): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "leave-out-"));
  try {
    const hosts = Object.fromEntries(BOXES.map((n) => [NAME(n), unreachable.includes(n)
      ? { ansible_connection: "ssh", ansible_host: "127.0.0.1", ansible_port: 1 }
      : { ansible_connection: "local" }]));
    writeFileSync(join(dir, "inventory.json"), JSON.stringify({ a11y_workers: { hosts } }));
    writeFileSync(join(dir, "ansible.cfg"), "[defaults]\nlocalhost_warning = False\nforks = 20\n");
    const run = spawnSync("ansible-playbook", ["-i", join(dir, "inventory.json"), playbook, ...args], { cwd: cwd || dir, encoding: "utf8",
      // Ansible's temp directories are under the home directory by default, which a sandboxed run may not write.
      env: { ...process.env, ANSIBLE_CONFIG: join(dir, "ansible.cfg"), ANSIBLE_NOCOLOR: "1", ANSIBLE_HOME: dir, ANSIBLE_LOCAL_TEMP: join(dir, "local"),
        ANSIBLE_REMOTE_TEMP: join(dir, "remote") } });
    return { status: run.status, out: `${run.stdout}\n${run.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const selected = (out: string): string[] => [...new Set([...out.matchAll(/^\s+(a11y-worker-\d+)$/gm)].map((match) => match[1]))].sort();

test("A11-1180: a run over the whole fleet leaves the silent parked boxes out, says which and why, and asks them nothing", async () => {
  for (const chosen of PLAYS) {
    for (const limit of WHOLE) {
      const asked: string[] = [];
      const answer = await gate(chosen, limit, { asked });
      assert.equal(answer.refusal, null, chosen);
      assert.deepEqual(answer.lines, PARKED.map((n) => `${NAME(n)} is left out: ${SINCE}`));
      assert.deepEqual(answer.leftOut?.map(({ box }) => box), PARKED.map(NAME));
      assert.deepEqual(asked, [4, 5, 6].map(NAME));
    }
  }
});

test("A11-1180: a box that is off and not parked still refuses the run, and only it is named", async () => {
  for (const chosen of PLAYS) {
    for (const limit of WHOLE) assert.match(String((await gate(chosen, limit, { off: [6] })).refusal), /off the network: {2}a11y-worker-6\n/);
  }
});

test("A11-1180: a parked box named in --limit stays in the run", async () => {
  const answer = await gate("patch.yml", "a11y-worker-2");
  assert.deepEqual(answer.leftOut?.map(({ box }) => box), ["a11y-worker-3"]);
  assert.match(String(answer.refusal), /off the network: {2}a11y-worker-2\n/);
});

test("A11-1180: --allow-offline for a box that is not parked leaves it out, and a name that is not held is still refused", async () => {
  const answer = await gate("provision-role.yml", undefined, { argv: ["--allow-offline=a11y-worker-6"], off: [6] });
  assert.equal(answer.refusal, null);
  assert.deepEqual(answer.leftOut?.map(({ box }) => box), [2, 3, 6].map(NAME));
  assert.ok(answer.lines.includes("a11y-worker-6 is left out: named with --allow-offline"), answer.lines.join("\n"));
  assert.match(String(answer.notice), /a11y-worker-6, each named with --allow-offline\. They are left out/);
  assert.match(String((await gate("provision-role.yml", undefined, { argv: ["--allow-offline=a11y-worker-5"] })).refusal), /refusing --allow-offline=a11y-worker-5/);
});

test("A11-1180: a box the run wakes is left out for --allow-offline only if it stays down", async () => {
  const answer = await gate("deploy.yml", "a11y-worker-5,a11y-worker-6", { argv: ["--allow-offline=a11y-worker-6"], off: [6] });
  assert.deepEqual(answer.wake, ["a11y-worker-6"]);
  assert.deepEqual(answer.leftOut?.map(({ box }) => box), PARKED.map(NAME));
  const passed: string[] = [];
  const woken = await wakeNamed({ boxes: ["a11y-worker-5", "a11y-worker-6"], allowOffline: ["a11y-worker-6"], passedOver: (boxes) => passed.push(...boxes) },
    { run: async () => 1, down: async () => ["a11y-worker-6"], say: () => {} });
  assert.equal(woken, null);
  assert.deepEqual(passed, ["a11y-worker-6"]);
});

test("A11-1180: the command names the boxes left out, is unchanged with none, and refuses a name a shell would read", () => {
  assert.ok(wrapperArgs("provision-role.yml", ["a11y-worker-2", "a11y-worker-3"]).join(" ").includes("-e a11y_leave_out=a11y-worker-2,a11y-worker-3"));
  assert.ok(!wrapperArgs("provision-role.yml", []).join(" ").includes("a11y_leave_out"));
  assert.throws(() => leaveOutExtraVars(["x;reboot"]), /may not reach a shell/);
});

test("A11-1180: the preflight's build pin is told which boxes are left out", async () => {
  const told: (string[] | undefined)[] = [];
  const run = { chosen: "deploy.yml", ref: "main", limitFlag: "a11y-worker-5", leaveOut: ["a11y-worker-2"], trial: null, ownNvda: null } as unknown as GatedRun;
  const real = process.stdout.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    await preflightBehindGates(run, { checkRef: () => {}, buildPin: async (_, leaveOut) => { told.push(leaveOut); }, ssh: () => "",
      readFleet: () => ({ workers: [], refusal: null }), probe: async () => ({ reachable: true, health: { busy: false } }), exit: (() => {}) as () => never });
  } finally {
    process.stdout.write = real;
  }
  assert.deepEqual(told, [["a11y-worker-2"]]);
});

for (const chosen of PLAYS) {
  test(`A11-1180: ${chosen} selects, on the wrapper's own arguments, the boxes that are not parked`, ansible, async () => {
    const leftOut = (await gate(chosen)).leftOut!.map(({ box }) => box);
    const [playbook, ...args] = wrapperArgs(chosen, leftOut);
    const { status, out } = play(join(ANSIBLE, playbook), [...args, "--list-hosts"]);
    assert.equal(status, 0, out);
    assert.deepEqual(selected(out), [4, 5, 6].map(NAME), out);
    const [, ...without] = wrapperArgs(chosen, []);
    assert.deepEqual(selected(play(join(ANSIBLE, chosen), [...without, "--list-hosts"]).out), BOXES.map(NAME), "negative control");
  });
}

test("A11-1180: a run with provision-role.yml's own hosts, serial and any_errors_fatal reaches every other box past a silent parked one", ansible, () => {
  const source = readFileSync(join(ANSIBLE, "provision-role.yml"), "utf8");
  const line = (key: string) => new RegExp(`^  ${key}: .*$`, "m").exec(source)![0];
  const dir = mkdtempSync(join(tmpdir(), "leave-out-play-"));
  try {
    writeFileSync(join(dir, "play.yml"), ["- name: Selection", line("hosts"), line("serial"), line("any_errors_fatal"), "  gather_facts: false", "  tasks:",
      "    - name: Reach the box", "      ansible.builtin.ping:", "    - name: Set it up", "      ansible.builtin.debug:", "        msg: set-up {{ inventory_hostname }}", ""].join("\n"));
    const run = (leaveOut: string[]) => {
      const args = wrapperArgs("provision-role.yml", leaveOut).slice(1);
      return play(join(dir, "play.yml"), args, { unreachable: PARKED, cwd: dir });
    };
    const left = run(PARKED.map(NAME));
    assert.equal(left.status, 0, left.out);
    assert.deepEqual([...left.out.matchAll(/set-up (a11y-worker-\d+)/g)].map((match) => match[1]).sort(), [4, 5, 6].map(NAME));
    const today = run([]);
    assert.equal(today.status, 4, `negative control: ${today.out}`);
    assert.ok(!today.out.includes("set-up"), today.out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A11-1180: the patch plan names a left-out box with its reason, and the gate refuses only for a silent box in the run", () => {
  const target = { release: "25H2", build: "26200.1", kb: "KB1" };
  const boxes = [{ name: "a11y-worker-6", reachable: false, busy: false, build: null }];
  const lines = patchPlan({ boxes, limitFlag: undefined, apply: false, target, leftOut: [{ box: "a11y-worker-2", why: SINCE }] });
  assert.ok(lines.includes(`  a11y-worker-2 is left out: ${SINCE}`), lines.join("\n"));
  assert.match(String(patchRefusal({ apply: true, limitFlag: undefined, boxes, allowOffline: [], target })), /a11y-worker-6 did not answer/);
});

test("A11-1180: the closing read of a whole-fleet patch does not ask a parked box, and still fails for a silent one that is not", async () => {
  const readFleet = () => ({ workers: [{ name: NAME(2), url: "u2", parked: { since: "2026-12-22", reason: "gone" } }, { name: NAME(4), url: "u4" }], refusal: null });
  const asked: string[] = [];
  const read = (boxes: string[] | null) => readAfterUpgrade(boxes, { readFleet,
    deps: { probe: async ({ name, url }) => { asked.push(name); return { name, url, reachable: false }; } } });
  const whole = await read(null);
  assert.deepEqual(asked, [NAME(4)]);
  assert.deepEqual(whole.parked, [NAME(2)]);
  assert.deepEqual(whole.unreachable, [NAME(4)]);
  assert.ok(closingRefusal(whole));
  asked.length = 0;
  await read([NAME(2)]);
  assert.deepEqual(asked, [NAME(2)], "a parked box --limit names is read");
});

test("A11-1180: the build pin judges the inventory's boxes that are in the run, whatever A11Y_WORKERS names", () => {
  const readFleet = () => ({ workers: [{ name: NAME(2), url: "u2" }, { name: NAME(4), url: "u4" }], refusal: null });
  const before = process.env.A11Y_WORKERS;
  process.env.A11Y_WORKERS = "http://192.0.2.2:8765";
  try {
    assert.deepEqual(buildPinFleet([NAME(2)], readFleet).map(({ name }) => name), [NAME(4)]);
  } finally {
    if (before === undefined) delete process.env.A11Y_WORKERS;
    else process.env.A11Y_WORKERS = before;
  }
});

test("A11-1180: a moved box that is left out is not handed to the identity check, and one in the run is", async () => {
  const answer = await linkGateFor({ chosen: "provision-role.yml", argv: ["--allow-offline=a11y-worker-6"], ansibleCfgText: "inventory = /etc/a11ign/inventory.yml\n",
    groupVarsText: "a11y_port: 8765\n", readInventories: () => [{ path: "/etc/a11ign/inventory.yml", text: inventory }],
    status: async () => ({ linkLayer: { lines: [], gate: { hold: false, off: [], unknown: [], moved: [5, 6].map((n) => ({ name: NAME(n), movedTo: "192.0.2.99" })) } } }) });
  assert.equal(answer.refusal, null);
  assert.deepEqual(answer.moved?.map(({ name }) => name), [NAME(5)]);
});

test("A11-1180: with nothing to leave out the build pin reads what it did before, and an inventory that cannot be read is said", async () => {
  const refused = () => ({ workers: [], refusal: "no inventory" });
  assert.throws(() => buildPinFleet([NAME(2)], refused), /could not be listed: no inventory/);
  await assert.rejects(readAfterUpgrade(null, { readFleet: refused }), /no inventory/);
  const before = process.env.A11Y_WORKERS;
  process.env.A11Y_WORKERS = "http://192.0.2.9:8765";
  try {
    assert.deepEqual(buildPinFleet([], refused).map(({ url }) => url), ["http://192.0.2.9:8765"]);
  } finally {
    if (before === undefined) delete process.env.A11Y_WORKERS;
    else process.env.A11Y_WORKERS = before;
  }
});
