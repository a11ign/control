/**
 * A11-825: the parked state. The reader, the readers that carry it, and `ansible/park.yml` RUN against a temporary inventory, so what the play writes is what
 * the reader reads. Nothing reaches a box.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { controlPlaneFleet } from "./control-plane-fleet.ts";
import { inventoryHosts } from "./fleet-discover.ts";
import { leaveOutParked, parkedByName } from "./fleet-parked.ts";
import { wakeSelection } from "./fleet-wake.ts";
import { convergeFleet } from "./fleet-converge.ts";

const MARK = { since: "2026-12-22", reason: "no answer to Wake on LAN, needs a physical check" };
const DECLARED = `          a11y_parked: "${MARK.since}: ${MARK.reason}"`;
const inventory = (parkedLines: string[] = [DECLARED]): string => [
  "all:", "  children:", "    a11y_control:", "      hosts:", "        a11y-control:", "          ansible_host: 127.0.0.1", "          ansible_connection: local",
  "    a11y_workers:", "      hosts:",
  "        a11y-worker-2:", "          ansible_host: 127.0.0.2", '          mac: "e8:6a:64:e2:3c:8d"', ...parkedLines,
  "        a11y-worker-3:", "          ansible_host: 127.0.0.3", '          mac: "8c:16:45:9d:0f:1b"', "",
].join("\n");

test("the reader gives the parked box its date and reason, and no other box a mark", () => {
  assert.deepEqual([...parkedByName(inventory())], [["a11y-worker-2", MARK]]);
  assert.equal(parkedByName(inventory([])).size, 0);
});

test("a value that does not parse, and the key outside a worker host, throw and name the line", () => {
  for (const bad of ["true", '"no date here"', '"2026-12-22: "', "2026-12-22: unquoted"]) {
    assert.throws(() => parkedByName(inventory([`          a11y_parked: ${bad}`])), /inventory line 13: a11y_parked of a11y-worker-2 must be/, bad);
  }
  assert.throws(() => parkedByName(inventory([]).replace("          ansible_connection: local", DECLARED)), /line 7: a11y_parked belongs to a host under a11y_workers/);
  const groupVar = `${inventory([])}      vars:\n        a11y_parked: "2026-12-22: all of them"\n`;
  assert.throws(() => parkedByName(groupVar), /belongs to a host/);
});

test("the mark travels on the worker entry, from the control plane's inventory and from this host's", () => {
  const fleet = controlPlaneFleet({ reads: [{ path: "inventory", text: inventory() }], sources: [], groupVarsText: "a11y_port: 8765\n" });
  assert.equal(fleet.refusal, null);
  assert.deepEqual(fleet.workers.map((w) => w.parked), [MARK, undefined]);
  assert.deepEqual(inventoryHosts(inventory()).map((h) => h.parked), [MARK, undefined]);
});

test("a malformed mark refuses the fleet rather than reading the box as usable", () => {
  const fleet = controlPlaneFleet({ reads: [{ path: "inv", text: inventory(["          a11y_parked: yes"]) }], sources: [], groupVarsText: "a11y_port: 8765\n" });
  assert.match(fleet.refusal ?? "", /a11y_parked of a11y-worker-2/);
});

test("a mark in the wrong place is refused for its place, whatever its value (A11-856)", () => {
  const text = `${inventory([])}      vars:\n        a11y_parked: true\n`;
  const fleet = controlPlaneFleet({ reads: [{ path: "inv", text }], sources: [], groupVarsText: "a11y_port: 8765\n" });
  assert.match(fleet.refusal ?? "", /a11y_parked belongs to a host under a11y_workers/);
});

test("fleet:wake with no names and converge skip a parked box and name it; a box named is still woken", () => {
  const declared = inventoryHosts(inventory());
  const all = wakeSelection(declared, []);
  assert.deepEqual(all.workers.map((w) => w.name), ["a11y-worker-3"]);
  assert.deepEqual(all.skipped, [`a11y-worker-2  parked since ${MARK.since}: ${MARK.reason}`]);
  assert.deepEqual(wakeSelection(declared, ["a11y-worker-2"]).workers.map((w) => w.name), ["a11y-worker-2"]);
  const converge = convergeFleet(inventory());
  assert.deepEqual(converge.workers.map((w) => w.name), ["a11y-worker-3"]);
  assert.deepEqual(converge.skipped, all.skipped);
  assert.equal(leaveOutParked(declared).usable.length, 1);
});

const HAS_ANSIBLE = spawnSync("ansible-playbook", ["--version"]).status === 0;
const NO_ANSIBLE = "ansible-playbook is not on PATH -- an honest skip, not a pass.";
const ANSIBLE_DIR = resolve(import.meta.dirname, "../ansible");

/** An empty config, so the run does not depend on the collections `ansible.cfg` asks for. */
function emptyConfig(inventoryPath: string): string {
  const path = join(dirname(inventoryPath), "..", `${basename(dirname(inventoryPath))}.cfg`);
  writeFileSync(path, "[defaults]\n");
  return path;
}

/** `park.yml` as shipped, against a temporary inventory whose control plane is this machine. Async, so a fake `/health` in this process can answer it. */
async function park(path: string, extra: Record<string, string>): Promise<{ status: number | null; output: string }> {
  const vars = { park_inventory: path, park_ansible_inventory: "ansible-inventory", park_port: "1", ...extra };
  const child = spawn("ansible-playbook", ["-i", path, "park.yml", "-e", JSON.stringify(vars)],
    { cwd: ANSIBLE_DIR, env: { ...process.env, ANSIBLE_CONFIG: emptyConfig(path) } });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  return new Promise((done) => child.on("close", (status) => done({ status, output })));
}

async function withInventory(run: (path: string, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "park-"));
  try {
    writeFileSync(join(dir, "inventory.yml"), inventory([]));
    await run(join(dir, "inventory.yml"), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(`${dir}.cfg`, { force: true });
  }
}

test("park.yml writes a mark the reader reads under that box alone, keeps a backup, and takes it away again only when the box answers",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => withInventory(async (path, dir) => {
    const reason = "no answer to Wake on LAN, switch port 15 (check power/cable).";
    const parked = await park(path, { box: "a11y-worker-2", state: "parked", reason });
    assert.equal(parked.status, 0, parked.output);
    const marks = parkedByName(readFileSync(path, "utf8"));
    assert.deepEqual([...marks.keys()], ["a11y-worker-2"]);
    assert.equal(marks.get("a11y-worker-2")?.reason, reason);
    assert.equal(readdirSync(dir).length, 2, "the file and its backup");

    const silent = await park(path, { box: "a11y-worker-2", state: "ready" });
    assert.notEqual(silent.status, 0, "a box that does not answer was returned to the fleet");
    assert.match(silent.output, /does not answer \/health, so it is not\s+returned/);

    const server = createServer((_, response) => { response.end("{}"); });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.2", listening));
    try {
      const port = String((server.address() as { port: number }).port);
      const back = await park(path, { box: "a11y-worker-2", state: "ready", park_port: port });
      assert.equal(back.status, 0, back.output);
      assert.equal(readFileSync(path, "utf8"), inventory([]), "the file is as it was before the box was parked");
      const answering = await park(path, { box: "a11y-worker-2", state: "parked", reason, park_port: port });
      assert.notEqual(answering.status, 0, "a box that answers was parked");
    } finally {
      server.close();
    }
  }));

test("park.yml takes a reason that ends in any permitted mark, and the reader reads it back", { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, async () => {
  await withInventory(async (path) => {
    for (const reason of ["cable/", "switch-", "power,", "port (", "no link)", "gone."]) {
      const run = await park(path, { box: "a11y-worker-2", state: "parked", reason });
      assert.equal(run.status, 0, `${reason}: ${run.output}`);
      assert.equal(parkedByName(readFileSync(path, "utf8")).get("a11y-worker-2")?.reason, reason);
    }
  });
});

test("park.yml refuses a box that is not one inventory worker, and a reason it could not write safely", { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE },
  () => withInventory(async (path) => {
    for (const extra of [
      { box: "a11y-worker-9", state: "parked", reason: "gone" },
      { box: "a11y-control", state: "parked", reason: "gone" },
      { box: "a11y-worker-2", state: "parked", reason: 'quote " and: colon' },
      { box: "a11y-worker-2", state: "parked", reason: "trailing space " },
      { box: "a11y-worker-2", state: "parked" },
    ] as Record<string, string>[]) {
      const run = await park(path, extra);
      assert.notEqual(run.status, 0, JSON.stringify(extra));
      assert.equal(readFileSync(path, "utf8"), inventory([]), `${JSON.stringify(extra)} wrote the inventory`);
    }
  }));
