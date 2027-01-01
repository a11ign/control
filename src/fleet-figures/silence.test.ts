/**
 * A BOX OUR POWER-OFF SWITCHED OFF IS ASLEEP, NOT UNREACHABLE (A11-1118): the sweep's finding beside the power-off's records, in the states and the error
 * lines, read by the real reader out of a real ledger.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bookShutdown } from "../fleet-leases/booking.ts";
import { WAKE_PROOF_FILE } from "../fleet-asleep/records.ts";
import { advanceBoxWatch } from "./box-watch.ts";
import type { BoxAnswer, BoxWatch } from "./box-watch.ts";
import { errorsFrom } from "./errors.ts";
import { figuresFrom } from "./figures.ts";
import { fleet, MINUTE } from "./fleet.fixture.ts";
import { readInputs } from "./read.ts";

const BOX = "a11y-worker-10";
/** The times of 2026-12-29: the power-off stamped the box, and 64 s later the sweep found it silent. */
const STAMPED = Date.parse("2026-12-29T08:20:18Z");
const SWEPT = Date.parse("2026-12-29T08:21:22Z");
const READ_AT = Date.parse("2026-12-29T08:25:00Z");
const PROVEN_BEFORE = STAMPED - 60 * MINUTE;

type Case = {
  stamp?: number;
  proof?: number;
  /** The sweep's `unreachableSince`, or null when it found nothing. */
  finding?: number | null;
  /** The watch's record of the box. */
  watch?: BoxWatch["boxes"][string];
  lease?: "power-off" | "power-off-elsewhere" | "freeze" | "job";
  proofsUnreadable?: boolean;
  ledgerUnreadable?: boolean;
  wakeFailed?: number;
};

const record = (over: object = {}) => ({ answeredAt: STAMPED - MINUTE, quietSince: READ_AT, silentSaid: false, counts: null, bootAt: null, memoryLow: false, errors: [], ...over });

/** The power-off's two records and the sweep's, as the case has them. */
function writeRecords(f: ReturnType<typeof fleet>, { stamp, proof, finding = SWEPT, proofsUnreadable, wakeFailed }: Case): void {
  f.runs("fleet-auto-off-state.json", { shutdownRequestedAt: stamp === undefined ? {} : { [BOX]: stamp } });
  if (proof !== undefined) f.runs("fleet-wake-proof.json", { provenAt: { [BOX]: proof } });
  if (proofsUnreadable) writeFileSync(join(f.dir, "control", WAKE_PROOF_FILE), "not json");
  f.json(f.sinceRecord, { version: 1, sweptAt: new Date(SWEPT).toISOString(), boxes: finding === null ? {}
    : { [BOX]: { unreachableSince: new Date(finding).toISOString(), ...(wakeFailed === undefined ? {} : { wakeFailedAt: new Date(wakeFailed).toISOString() }) } } });
}

function takeLease({ ledger }: ReturnType<typeof fleet>, lease: NonNullable<Case["lease"]>): void {
  if (lease === "freeze" || lease === "job") {
    ledger.tryTake({ id: lease, holder: lease, kind: lease === "job" ? "capture" : "maintain", label: lease, boxes: [BOX] });
    return;
  }
  const box = lease === "power-off" ? BOX : "a11y-worker-9";
  assert.equal(bookShutdown(ledger, box, { holder: "fleet-auto-off:t", ttlMs: 15 * MINUTE }).held, true);
}

/** The box's state and its `box-unreachable` lines. */
function seen(given: Case): { state: unknown; lines: string[] } {
  const f = fleet(READ_AT);
  try {
    writeRecords(f, given);
    f.runs("fleet-box-watch.json", { version: 1, at: READ_AT, boxes: given.watch ? { [BOX]: given.watch } : {} });
    if (given.lease) takeLease(f, given.lease);
    const inputs = readInputs(f.options({ inventory: () => [{ name: BOX }], ...(given.ledgerUnreadable ? { ledgerPath: unreadableLedger(f.dir) } : {}) }));
    const state = figuresFrom(inputs).find((s) => s.name === "a11y_fleet_box_state" && s.value === 1)?.labels.state;
    return { state, lines: errorsFrom(inputs, 0).filter((line) => line.kind === "box-unreachable").map((line) => line.id) };
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}

function unreadableLedger(dir: string): string {
  const path = join(dir, "no-ledger.json");
  writeFileSync(path, "not json");
  return path;
}

const ASLEEP = { state: "asleep", lines: [] };
const sweepLine = (finding = SWEPT) => ({ state: "unreachable", lines: [`sweep:${BOX}:${finding}`] });

test("a11y-worker-10 as it was: stamped, proven before that, and found silent 64 s later, is asleep with no line", () => {
  const off = { stamp: STAMPED, proof: PROVEN_BEFORE };
  assert.deepEqual(seen({ ...off, watch: record() }), ASLEEP);
  assert.deepEqual(seen(off), ASLEEP, "nor where the watch has no record of the box");
});

test("a box whose wake failed has no proof, and stays unreachable with its line", () => {
  assert.deepEqual(seen({ stamp: STAMPED }), sweepLine());
});

test("a box with a proof newer than the stamp, found silent after that wake, stays unreachable with its line", () => {
  assert.deepEqual(seen({ stamp: STAMPED, proof: STAMPED + 10_000 }), sweepLine());
});

test("a leased box silent for 10 minutes reads held, with the watch's line", () => {
  let watch: BoxWatch | null = null;
  const silent: BoxAnswer = { name: BOX, answered: false, expectedOn: true };
  for (let ago = 11; ago >= 0; ago -= 1) watch = advanceBoxWatch(watch, [silent], READ_AT - ago * MINUTE);
  const { state, lines } = seen({ stamp: STAMPED, proof: PROVEN_BEFORE, watch: watch!.boxes[BOX], lease: "job" });
  assert.equal(state, "held");
  assert.deepEqual(lines, watch!.boxes[BOX]!.errors.map((e) => e.id));
  assert.equal(lines.length, 1);
});

test("an asleep box a job has just leased to wake it reads held, and the sweep's old finding says nothing", () => {
  assert.deepEqual(seen({ stamp: STAMPED, proof: PROVEN_BEFORE, lease: "job" }), { state: "held", lines: [] });
});

test("a wake that worked after the sweep ends its finding, though the power-off has not dropped the stamp yet", () => {
  assert.deepEqual(seen({ stamp: STAMPED, proof: SWEPT + 10_000 }), { state: "idle", lines: [] });
});

test("an answer the watch heard after the sweep ends its finding, though the proofs cannot be read", () => {
  const { lines } = seen({ stamp: STAMPED, proofsUnreadable: true, watch: record({ answeredAt: SWEPT + 10_000 }) });
  assert.deepEqual(lines, []);
});

test("the gap before the stamp: under the power-off's own lease a sweep finding gives no line, with a watch record and without", () => {
  const held = { state: "held", lines: [] };
  assert.deepEqual(seen({ proof: PROVEN_BEFORE, lease: "power-off", watch: record() }), held);
  assert.deepEqual(seen({ proof: PROVEN_BEFORE, lease: "power-off" }), held);
  assert.deepEqual(seen({ proof: PROVEN_BEFORE, lease: "freeze" }).lines, [`sweep:${BOX}:${SWEPT}`], "another lease explains no silence");
});

test("the gap before the stamp: the watch reads the box silent, and by the next tick it is stamped and asleep with no line", () => {
  const answered = advanceBoxWatch(null, [{ name: BOX, answered: true, expectedOn: true }], STAMPED - MINUTE);
  const inTheGap = advanceBoxWatch(answered, [{ name: BOX, answered: false, expectedOn: true }], STAMPED);
  const next = advanceBoxWatch(inTheGap, [{ name: BOX, answered: false, expectedOn: false }], READ_AT);
  assert.deepEqual(seen({ stamp: STAMPED, proof: PROVEN_BEFORE, finding: null, watch: next.boxes[BOX] }), ASLEEP);
});

test("with the proofs unreadable nothing explains the silence, and the sweep's finding stands with its line", () => {
  assert.deepEqual(seen({ stamp: STAMPED, proofsUnreadable: true }), sweepLine());
});

test("a proof of the sweep's own time is not an answer since it: the finding stands", () => {
  assert.deepEqual(seen({ stamp: STAMPED, proof: SWEPT }), sweepLine());
});

test("the power-off's lease on another box explains nothing about this one", () => {
  assert.deepEqual(seen({ proof: PROVEN_BEFORE, lease: "power-off-elsewhere" }).lines, [`sweep:${BOX}:${SWEPT}`]);
});

test("with the ledger unreadable no box is known to be shutting down, and the sweep's line is still told", () => {
  assert.deepEqual(seen({ proof: PROVEN_BEFORE, ledgerUnreadable: true }).lines, [`sweep:${BOX}:${SWEPT}`]);
});

test("A11-1218: the sweep's wake failed after the stamp and the old proof survived: unreachable with its line", () => {
  assert.deepEqual(seen({ stamp: STAMPED, proof: PROVEN_BEFORE, wakeFailed: SWEPT, watch: record() }), sweepLine());
});

test("A11-1218: a failed wake from before the stamp is over, and the box is asleep with no line", () => {
  assert.deepEqual(seen({ stamp: STAMPED, proof: PROVEN_BEFORE, wakeFailed: STAMPED - MINUTE }), ASLEEP);
});
