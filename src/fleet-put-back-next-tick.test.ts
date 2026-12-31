// no-token: gh -- `ownNvdaCommand` runs with the plays, the control machine and `gh` injected.
/**
 * A11-1166: a box put back is given to a waiting job at the service's next tick, with no hourly check between. One real lease ledger and one drift file
 * are shared by the job service and `fleet:own-nvda --put-back`, so a drift reading taken while the box is leased skips it and carries what it had.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { driftRecordOf, parseDriftRecord } from "./fleet-drift.ts";
import { driftReader } from "./fleet-jobs/drift.ts";
import { staticResolver } from "./fleet-jobs/fake-fleet.ts";
import { harness } from "./fleet-jobs/runner.fixture.ts";
import type { BoxRequest } from "./fleet-jobs/types.ts";
import { bookReads, tryTake } from "./fleet-leases/booking.ts";
import { LeaseLedger } from "./fleet-leases/ledger.ts";
import type { DriftField } from "./fleet-pins.ts";
import { ownNvdaCommand, type OwnNvdaDeps } from "./fleet-own-nvda.ts";

const BOX = "a11y-worker-7";
const MANIFEST = { "Worker code": "manifestcode", Edge: "150", NVDA: "2026.3.2" };
type Field = keyof typeof MANIFEST;
type OnBox = Record<Field, string>;

type Given = {
  /** What the box differs in once the deploy has ended. */
  after?: Partial<OnBox>;
  /** The deploy's exit status. */
  deploy?: number;
  args?: string[];
};

/** A box on a trial, read as such by the last check, and everything that shares its ledger and drift record. */
function onTrialBox({ after = {}, deploy = 0, args = [] }: Given = {}) {
  const dir = mkdtempSync(join(tmpdir(), "put-back-next-tick-"));
  const path = join(dir, "fleet-drift.json");
  const ledger = new LeaseLedger(join(dir, "ledger.json"));
  const box: OnBox = { ...MANIFEST, "Worker code": "trialcode" };
  let written = "";
  let readings = 0;

  /** The drift check: a box under a `maintain` lease is not asked, and its last differences are carried. */
  const readDrift = (): string => {
    const now = new Date(Date.now() + readings);
    const { skipped, release } = bookReads(ledger, { id: "fleet-drift:1", holder: "fleet-drift:1", label: "a11y-fleet-drift", boxes: [BOX] });
    const read = BOX in skipped ? [] : [BOX];
    const differences = read.flatMap((name) => (Object.keys(MANIFEST) as Field[]).filter((field) => box[field] !== MANIFEST[field])
      .map((field) => ({ box: name, field: field as DriftField, has: box[field], wants: MANIFEST[field] })));
    const record = driftRecordOf({ drift: { failed: differences.length > 0, expected: { ...MANIFEST, Windows: "1", Display: "on" }, unreadable: null, differences, lines: [] },
      probes: [{ name: BOX, url: "http://192.0.2.1:8765", reachable: BOX in skipped ? false : true }], previous: parseDriftRecord(written), freeze: null, now });
    release();
    written = JSON.stringify({ ...record, skipped });
    writeFileSync(path, written);
    // The reader follows the mtime, which two writes of one instant would share.
    readings += 1;
    utimesSync(path, readings, readings);
    return `${now.toISOString()}\n${written}`;
  };
  readDrift();

  const asked: string[] = [];
  const deps = {
    play: async (playArgs: string[]) => {
      if (playArgs.includes("--preflight") || playArgs[0] !== "--playbook=deploy.yml") return 0;
      Object.assign(box, deploy === 0 ? { "Worker code": MANIFEST["Worker code"], ...after } : after);
      readDrift(); // the deploy's own re-read, made while the box is still leased
      return deploy;
    },
    remote: (command: string) => {
      if (command.includes("a11y-fleet-drift.service")) {
        asked.push("retake");
        return readDrift();
      }
      const lease = /deploy-lease\.ts (take|release) (\S+)/.exec(command);
      if (!lease) return "";
      const [, verb, id] = lease as unknown as [string, string, string];
      if (verb === "release") ledger.releaseAll(id);
      else assert.ok(tryTake(ledger, { id, holder: id, kind: "maintain", label: "A11-932", boxes: [BOX], ttlMs: 60_000 }).taken);
      return JSON.stringify({ taken: true, takenAt: Date.now() });
    },
    say: () => {},
    leases: () => [],
  } as unknown as OwnNvdaDeps;

  const t = harness({ boxes: staticResolver([{ name: BOX, url: "http://127.0.0.1:1/w" }]), drift: driftReader(path) }, { ledger });
  const putBack = () => ownNvdaCommand(["--put-back", "--owner=A11-932", `--limit=${BOX}`, "--allow-protocol-change", ...args], deps);
  return { ...t, asked, putBack, done: () => { t.done(); rmSync(dir, { recursive: true, force: true }); } };
}

const JOBS: [string, BoxRequest][] = [["a ready", { kind: "ready" }], ["a count", { kind: "count", count: 1 }]];

for (const [name, boxes] of JOBS) {
  test(`${name} job waiting for a box named for Worker code gets it at the next tick after the put-back`, async () => {
    const t = onTrialBox();
    const id = t.submit(boxes);
    await t.drain();
    assert.equal(t.store.readState(id), null, "left out while it is on the trial's code");
    assert.equal(await t.putBack(), 0);
    await t.drain();
    assert.deepEqual([t.state(id).state, t.state(id).boxes], ["done", [BOX]]);
    t.done();
  });
}

const STILL_OFF: [string, Given][] = [
  ["the put-back failed and left the trial's code", { deploy: 2 }],
  ["it still differs in Edge", { after: { Edge: "149" } }],
  ["it still differs in NVDA", { after: { NVDA: "2026.1.1" } }],
];

for (const [why, given] of STILL_OFF) {
  test(`a box is still left out when ${why}`, async () => {
    const t = onTrialBox(given);
    const id = t.submit({ kind: "ready" });
    await t.drain();
    await t.putBack();
    await t.drain();
    assert.deepEqual(t.asked, ["retake"], "it was read, and the reading leaves it out");
    assert.equal(t.store.readState(id), null);
    t.done();
  });
}

test("nothing is read again while a play may still be on the boxes, or under a lease that is the caller's", async () => {
  for (const given of [{ deploy: 4 }, { args: ["--lease=mine"] }]) {
    const t = onTrialBox(given);
    await t.putBack();
    assert.deepEqual(t.asked, [], JSON.stringify(given));
    t.done();
  }
});
