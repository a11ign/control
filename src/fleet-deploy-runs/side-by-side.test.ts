// no-token: gh -- the runs are `control.fixture.ts`'s, with `ssh`, the claim and `exit` injected; no `gh` call is reached.
/** A11-1094: a deploy is kept apart by its boxes' leases, so runs of different boxes go side by side and runs that share one do not. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { controlMachine, type ControlMachine } from "./control.fixture.ts";
import { ownNvdaRun } from "./own-nvda.ts";
import { trialLines, trialStatuses } from "../fleet-trials.ts";

async function onControl(body: (control: ControlMachine) => Promise<void>): Promise<void> {
  const control = controlMachine();
  try { await body(control); } finally { control.dispose(); }
}
const openClaims = (control: ControlMachine) => control.claims().filter((claim) => claim.endedAt === undefined).map((claim) => claim.boxes?.join(",") ?? claim.operation);
const unitsRunning = (control: ControlMachine) => Object.values(control.units()).filter((unit) => unit.sub === "running").length;
const releaseEverything = (control: ControlMachine) => { for (const lease of new Set(Object.values(control.held()).flat())) control.ledger.releaseAll(lease); };

test("A11-1094: two deploys of different boxes run side by side: trial and trial, trial and put-back, put-back and put-back", async () => {
  for (const [first, second] of [["A11-1", "A11-2"], ["A11-1", null], [null, null]] as const) {
    await onControl(async (control) => {
      const a = await control.run({ holder: "a", boxes: "w3", owner: first });
      const b = await control.run({ holder: "b", boxes: "w4", owner: second });
      assert.deepEqual([a.status, b.status], [0, 0], a.out + b.out);
      assert.notEqual(a.unit, b.unit, "each has a unit of its own");
      assert.equal(unitsRunning(control), 2);
      assert.deepEqual(openClaims(control).sort(), ["w3", "w4"]);
      assert.deepEqual(Object.keys(control.held()).sort(), ["w3", "w4"]);
      assert.deepEqual(control.records().map((record) => `${record.box} ${record.owner}`), [first && `w3 ${first}`, second && `w4 ${second}`].filter(Boolean));
      assert.match(a.out, /box given \S+Z, deploy started \S+Z \(\d+ s\)/);
    });
  }
});

test("A11-1094: two deploys that share a box do not: the lease refuses, and after it has lapsed the running unit still does", () => onControl(async (control) => {
  const first = await control.run({ holder: "a", boxes: "w3,w4", owner: "A11-1" });
  const leased = await control.run({ holder: "b", boxes: "w4,w5", owner: "A11-2" });
  assert.equal(leased.status, 2);
  assert.match(leased.out, /REFUSING deploy\.yml: the boxes could not all be leased: w4 is held by fleet-deploy:A11-1:/);
  assert.equal(leased.unit, null);
  assert.equal("w5" in control.held(), false, "all or none");
  releaseEverything(control);
  const lapsed = await control.run({ holder: "c", boxes: "w4,w5", owner: "A11-2" });
  assert.equal(lapsed.status, 2, lapsed.out);
  assert.match(lapsed.out, /a play is running on w4, w5 or over the whole fleet/);
  assert.match(lapsed.out, new RegExp(`${first.unit}\\.service is running on w3, w4\\. If it is hung, stop it with: pnpm run fleet:stop -e unit=${first.unit}\\n`));
  assert.deepEqual(control.held(), {}, "the refused run keeps nothing");
  assert.deepEqual(control.records().map((record) => record.owner), ["A11-1", "A11-1"], "and writes nothing over the first's records");
  assert.deepEqual(openClaims(control), ["w3,w4"]);
}));

test("A11-1094: an ended unit that still says `active` blocks nothing", () => onControl(async (control) => {
  const first = await control.run({ holder: "a", boxes: "w3", owner: "A11-1" });
  control.endPlay(first.unit!);
  assert.equal(control.units()[`${first.unit}.service`]!.active, "active");
  releaseEverything(control);
  const again = await control.run({ holder: "b", boxes: "w3", owner: "A11-1" });
  assert.equal(again.status, 0, again.out);
  assert.equal(`${first.unit}.service` in control.units(), false, "the finished unit of the same box is removed at the next start");
}));

test("A11-1094: a fleet run is refused beside a deploy of named boxes, and such a deploy beside a fleet run", async () => {
  for (const chosen of ["deploy.yml", "provision-role.yml", "patch.yml", "recover.yml"]) {
    await onControl(async (control) => {
      const box = await control.run({ holder: "a", boxes: "w3", owner: "A11-1" });
      const fleet = await control.run({ holder: "b", chosen });
      assert.equal(fleet.status, 2, `${chosen}: ${fleet.out}`);
      assert.match(fleet.out, /fleet lock is held by deploy\.yml of w3/, chosen);
      control.endPlay(box.unit!);
      const after = await control.run({ holder: "b", chosen });
      assert.equal(after.status, 0, `${chosen}: ${after.out}`);
      const beside = await control.run({ holder: "c", boxes: "w4", owner: "A11-2" });
      assert.equal(beside.status, 2, `${chosen}: ${beside.out}`);
      assert.match(beside.out, new RegExp(`fleet lock is held by ${chosen.replace(".", "\\.")} \\(`), chosen);
      assert.equal("w4" in control.held(), false, chosen);
    });
  }
});

test("A11-1094: a whole-fleet deploy that waits lets the box deploys end, keeps new ones out meanwhile, then starts", () => onControl(async (control) => {
  const a = await control.run({ holder: "a", boxes: "w3", owner: "A11-1" });
  const b = await control.run({ holder: "b", boxes: "w4", owner: "A11-2" });
  const newcomers: { status: number; out: string }[] = [];
  let looks = 0;
  const fleet = await control.run({ holder: "fleet", waitMinutes: 30, onWait: async () => {
    looks += 1;
    if (looks === 1) newcomers.push(await control.run({ holder: "d", boxes: "w5", owner: "A11-3" }));
    if (looks === 2) control.endPlay(a.unit!);
    if (looks === 3) control.endPlay(b.unit!);
    if (looks > 10) throw new Error("the fleet run never started");
  } });
  assert.equal(fleet.status, 0, fleet.out);
  assert.equal(fleet.unit, "a11y-fleet-deploy");
  assert.equal(looks, 3, "it started only once BOTH had ended");
  assert.equal(newcomers[0]!.status, 2, newcomers[0]!.out);
  assert.match(newcomers[0]!.out, /it waits for the deploys of named boxes to end/);
}));

test("A11-1094: a deploy that waits for a box starts once it is released, having said when the box was given", () => onControl(async (control) => {
  const first = await control.run({ holder: "a", boxes: "w3", owner: "A11-1" });
  const lease = Object.values(control.held()).flat()[0]!;
  // The first command's end, while the second is blocked in the lease queue: it releases the box.
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  control.later(1500, `cd '${repo}' && '${process.execPath}' src/fleet-leases/deploy-lease.ts release ${lease}`);
  const second = await control.run({ holder: "b", boxes: "w3", owner: "A11-2", waitMinutes: 5, onWait: () => control.endPlay(first.unit!) });
  assert.equal(second.status, 0, second.out);
  assert.notEqual(second.unit, first.unit);
  assert.match(second.out, /box given \S+Z, deploy started \S+Z/);
  assert.deepEqual(control.records().map((record) => record.owner), ["A11-2"]);
}));

test("A11-1094: at its deadline a waiting deploy exits 2 naming the holder, and leaves no queue entry, lease, claim or record", () => onControl(async (control) => {
  control.ledger.tryTake({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "A11-930", boxes: ["w3"] });
  const waited = await control.run({ holder: "b", boxes: "w3", owner: "A11-2", waitMinutes: 1, clockOffsetMs: -58_000 });
  assert.equal(waited.status, 2, waited.out);
  assert.match(waited.out, /w3 is held by fleet-jobs:j/);
  assert.match(waited.out, /Waited 1 min/);
  control.ledger.releaseAll("j");
  assert.equal(control.ledger.tryTake({ id: "k", holder: "fleet-jobs:k", kind: "capture", label: "A11-931", boxes: ["w3"] }).taken, true,
    "no entry of the deploy's is ahead of the next job");
  assert.deepEqual(openClaims(control), []);
  assert.deepEqual(control.records(), []);
  assert.deepEqual(control.units(), {});
}));

test("A11-1094: under `--lease` the deploy runs on the caller's live maintain lease, and neither takes nor releases one", () => onControl(async (control) => {
  const take = (id: string, kind: "maintain" | "capture", boxes: string[]) => control.ledger.tryTake({ id, holder: id, kind, label: "A11-1", boxes });
  take("mine", "maintain", ["w3", "w4"]);
  const ran = await control.run({ holder: "a", boxes: "w3", owner: "A11-1", lease: "mine" });
  assert.equal(ran.status, 0, ran.out);
  assert.deepEqual(control.held(), { w3: ["mine"], w4: ["mine"] });
  take("small", "maintain", ["w5"]);
  take("capture", "capture", ["w7"]);
  for (const [lease, boxes, why] of [["gone", "w6", /no live lease gone/], ["small", "w5,w6", /does not cover w6/], ["capture", "w7", /is a capture lease/]] as const) {
    const refused = await control.run({ holder: "b", boxes, owner: "A11-1", lease });
    assert.equal(refused.status, 2, refused.out);
    assert.match(refused.out, why);
    assert.equal(refused.unit, null);
  }
}));

const PINNED = ownNvdaRun({ owner: "A11-1", off: false, pinPath: undefined });
const ownNvda = (owner: string) => ({ ...(PINNED as Exclude<typeof PINNED, { refusal: string }>), owner });

test("A11-1094: our NVDA put on a box is recorded for its owner, and a second ticket is refused, naming the holder", () => onControl(async (control) => {
  const first = await control.run({ holder: "a", chosen: "own-nvda.yml", boxes: "w3", ownNvda: ownNvda("A11-1") });
  assert.equal(first.status, 0, first.out);
  assert.match(control.units()[`${first.unit}.service`]!.description, /^a11y-own-nvda:\S+Z:w3$/);
  const [record] = control.records();
  assert.equal(record!.owner, "A11-1");
  assert.match(record!.ownNvda!, /\(run \d+\)$/);
  assert.match(trialLines(trialStatuses({ records: control.records(), jobsOf: () => null, now: Date.now() }), Date.now()).join("\n"),
    /^TRIAL w3: our NVDA \S+ \(run \d+\) for A11-1 since /);
  const leased = await control.run({ holder: "b", chosen: "own-nvda.yml", boxes: "w3", ownNvda: ownNvda("A11-2") });
  assert.equal(leased.status, 2, leased.out);
  assert.match(leased.out, /w3 is held by fleet-deploy:A11-1:/);
  control.endPlay(first.unit!);
  releaseEverything(control);
  for (const second of [{ chosen: "own-nvda.yml", ownNvda: ownNvda("A11-2") }, { owner: "A11-2" }]) {
    const refused = await control.run({ holder: "c", boxes: "w3", ...second });
    assert.equal(refused.status, 2, refused.out);
    assert.match(refused.out, /w3 \(A11-1\)/);
    assert.equal(refused.unit, null);
    assert.deepEqual(control.records().map((kept) => kept.owner), ["A11-1"]);
    assert.deepEqual(control.held(), {});
  }
}));

test("A11-1094: a whole-fleet deploy removes the finished units of earlier box deploys, so its own run is the one a put-back means", () => onControl(async (control) => {
  const box = await control.run({ holder: "a", boxes: "w3" });
  control.endPlay(box.unit!);
  releaseEverything(control);
  const fleet = await control.run({ holder: "b" });
  assert.equal(fleet.status, 0, fleet.out);
  assert.deepEqual(Object.keys(control.units()), ["a11y-fleet-deploy.service"]);
}));

test("A11-1094: a deploy of named boxes that may wait puts no waiting claim on the fleet, so other boxes still deploy", () => onControl(async (control) => {
  const first = await control.run({ holder: "a", boxes: "w3", owner: "A11-1", waitMinutes: 5 });
  assert.equal(first.status, 0, first.out);
  const other = await control.run({ holder: "b", boxes: "w4", owner: "A11-2" });
  assert.equal(other.status, 0, other.out);
}));
