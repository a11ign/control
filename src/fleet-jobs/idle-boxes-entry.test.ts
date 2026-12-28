/**
 * `remote.ts list` AND `lease-list` AS THE CONTROL PLANE RUNS THEM (A11-1065, A11-1088): the real entry point as a process, which reads the
 * inventory, the drift record, the trial records and the sweep record itself. The inventory arrives over `ssh`, so a stand-in `ssh` on `PATH` answers for the control plane. No box and no network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import { ledgerPathIn } from "../fleet-leases/paths.ts";
import { holderOf, ledgerClaims } from "./claims.ts";
import { JobStore, newJobId } from "./store.ts";
import { STORE_VERSION } from "./types.ts";
import type { JobRequest } from "./types.ts";

const REMOTE = new URL("./remote.ts", import.meta.url).pathname;
const BOXES = ["w2", "w3", "w4", "w5"];
const INVENTORY = ["==> /etc/a11ign/inventory.yml", "all:", "  children:", "    a11y_workers:", "      hosts:",
  ...BOXES.flatMap((name, i) => [`        ${name}:`, `          ansible_host: 192.0.2.${i + 2}`, ...(name === "w2" ? ['          a11y_parked: "2026-10-20: no answer"'] : [])]), ""].join("\n");
const DRIFT = JSON.stringify({ differences: [{ box: "w3", field: "Edge", has: "1", wants: "2" }] });
const TRIALS = JSON.stringify([{ box: "w4", owner: "A11-1", release: "nvda-worker@1.0.0", code: "c", core: "c", startedAt: "2026-10-25T09:00:00Z" }]);

const SWEPT = "2026-10-25T08:00:00.000Z";
const SWEEP = JSON.stringify({ version: 1, sweptAt: SWEPT, boxes: { w5: { unreachableSince: SWEPT, offBuildSince: null, offBuildFields: [] } } });

/** A control plane in a temp folder: one job waiting for `w5`, which another job holds. */
function controlPlane() {
  const dir = mkdtempSync(join(tmpdir(), "fleet-jobs-entry-"));
  const store = new JobStore(join(dir, "jobs"));
  const ledger = new LeaseLedger(ledgerPathIn(join(dir, "leases")));
  const at = new Date();
  const request: JobRequest = { version: STORE_VERSION, id: newJobId(at, () => "a11"), label: "A11-1065", pages: ["https://x.test/a"],
    boxes: { kind: "named", names: ["w5"] }, passes: 1, body: {}, freeze: null, submittedBy: "t@h", submittedAt: at.toISOString() };
  assert.ok(ledger.tryTake({ id: "fj-holder", holder: holderOf("fj-holder"), kind: "capture", label: "another", boxes: ["w5"] }).taken);
  store.writeRequest(request);
  ledgerClaims(ledger).enqueue(request);
  const file = (name: string, text: string): string => { writeFileSync(join(dir, name), text); return join(dir, name); };
  file("inventory", INVENTORY);
  const drift = file("drift.json", DRIFT);
  const trials = file("trials.json", TRIALS);
  const since = file("since.json", SWEEP);
  const asked = file("asked", "");
  const answer = (script: string): void => chmodSync(file("ssh", `#!/bin/sh\n${script}\n`), 0o755);
  answer(`echo >> '${asked}'\ncat '${join(dir, "inventory")}'`);
  const run = (command: string) => spawnSync(process.execPath, [REMOTE, command], { encoding: "utf8", env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`,
    A11Y_CONTROL_HOST: "192.0.2.1", A11Y_PVE_KEY: join(dir, "no-key"), A11Y_FLEET_JOBS_DIR: store.dir, A11Y_FLEET_LEASES_DIR: join(dir, "leases"),
    A11Y_FLEET_DRIFT_FILE: drift, A11Y_FLEET_TRIALS_FILE: trials, A11Y_FLEET_SINCE_FILE: since } });
  const inventoryReads = (): number => readFileSync(asked, "utf8").length;
  return { id: request.id, drift, trials, answer, list: () => run("list"), leaseList: () => run("lease-list"), inventoryReads, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const listed = (stdout: string): string[] => (JSON.parse(stdout) as { id: string }[]).map((row) => row.id);

test("`remote.ts list` reads the inventory, the drift record and the trial records itself, and says why each box is idle", () => {
  const plane = controlPlane();
  try {
    const reply = plane.list();
    assert.equal(reply.status, 0, reply.stderr);
    assert.deepEqual(reply.stderr.split("\n").filter(Boolean), [
      "w2 is idle and out of capture: parked since 2026-10-20: no answer",
      "w3 is idle and out of capture: off the manifest: Edge is 1, the manifest wants 2",
      "w4 is idle and out of capture: on A11-1's trial of nvda-worker@1.0.0 since 2026-10-25T09:00:00Z",
    ]);
    assert.deepEqual(listed(reply.stdout), [plane.id]);
  } finally { plane.done(); }
});

test("`remote.ts lease-list` reads the sweep record too, says of each box whether it is out, and reads the inventory once", () => {
  const plane = controlPlane();
  try {
    const reply = plane.leaseList();
    assert.equal(reply.status, 0, reply.stderr);
    assert.deepEqual((JSON.parse(reply.stdout) as { boxes: unknown }).boxes, [
      { box: "w2", out: "parked since 2026-10-20: no answer", trial: null },
      { box: "w3", out: "off the manifest: Edge is 1, the manifest wants 2", trial: null },
      { box: "w4", out: null, trial: "A11-1" },
      { box: "w5", out: `unreachable since ${SWEPT}`, trial: null },
    ]);
    assert.equal(plane.inventoryReads(), 1);
  } finally { plane.done(); }
});

const UNREADABLE: [string, (plane: ReturnType<typeof controlPlane>) => void, RegExp][] = [
  ["the drift record", (plane) => writeFileSync(plane.drift, "not json"), /the fleet drift record is not JSON/],
  ["the trial records", (plane) => writeFileSync(plane.trials, "not json"), /is not JSON/],
  ["the inventory", (plane) => plane.answer("echo 'no route to host' >&2; exit 255"), /the control plane could not be reached \(no route to host\)/],
];

for (const [what, spoil, why] of UNREADABLE) {
  test(`\`remote.ts list\` says in one line that ${what} cannot be read, and still lists the jobs`, () => {
    const plane = controlPlane();
    try {
      spoil(plane);
      const reply = plane.list();
      assert.equal(reply.status, 0, reply.stderr);
      const said = reply.stderr.split("\n").filter(Boolean);
      assert.equal(said.length, 1, reply.stderr);
      assert.match(said[0]!, /^whether boxes are idle while jobs wait cannot be told: /);
      assert.match(said[0]!, why);
      assert.deepEqual(listed(reply.stdout), [plane.id]);
    } finally { plane.done(); }
  });
}
