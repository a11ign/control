// no-token: captureTimes -- `harness` gets `staticResolver` and an injected capture and health read; the rest drives pure functions. Nothing reaches `resolveDispatch`, `captureTimes` or `gh`.
/**
 * A11-857: a job's `agreement` compares the boxes that captured, not every box it was given. A small job on `--boxes ready` is given every ready box,
 * and one on other versions that ran nothing made `consistent` false, so no `collect` wrote a record for captures that all agreed.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildManifest } from "./manifest.ts";
import { harness } from "./runner.fixture.ts";
import { renderView, viewJob } from "./view.ts";
import { FACTS_STORE_VERSION, STORE_VERSION } from "./types.ts";
import type { BoxReading, CaptureEntry, JobRequest, JobStateFile } from "./types.ts";

const AT = "2026-12-22T02:46:30.000Z";

const request: JobRequest = {
  version: STORE_VERSION, id: "fj-20261222T024626Z-3da2cd", label: "A11-857", pages: ["https://x.test/a"], boxes: { kind: "ready" }, passes: 1,
  body: {}, freeze: null, submittedBy: "agent@host", submittedAt: AT };

const on = (screenReaderVersion: string): BoxReading => ({ code: "c", environment: { screenReaderVersion }, policy: null });

const capture = (box: string, status: CaptureEntry["status"], over: Partial<CaptureEntry> = {}): CaptureEntry =>
  ({ page: "https://x.test/a", pass: 1, file: `${box}.json`, box, status, ...over });
const sent = (box: string, status: "done" | "failed" = "done") => capture(box, status, { startedAt: AT, finishedAt: AT });

/** w2, w3 and w4 are on one NVDA; w8 is on another. */
const oneBoxDiffers: Record<string, BoxReading> = { w2: on("2026.1.1"), w3: on("2026.1.1"), w4: on("2026.1.1"), w8: on("2026.3.2") };

function manifestOf(captures: CaptureEntry[], readings: Record<string, BoxReading | null> = oneBoxDiffers) {
  const state: JobStateFile = { version: STORE_VERSION, state: "done", boxes: Object.keys(readings), readings, dropped: [], captures, notes: [], startedAt: AT };
  return buildManifest({ request, state, pins: { pins: {} } });
}

test("a box on other versions that captured nothing does not make the job inconsistent, and is still listed", () => {
  const manifest = manifestOf([sent("w4"), sent("w2"), sent("w2"), sent("w3")]);
  assert.equal(manifest.agreement.consistent, true);
  assert.deepEqual(manifest.agreement.mismatches, []);
  assert.deepEqual(manifest.agreement.boxes, ["w2", "w3", "w4"], "the compared boxes, in the job's box order");
  assert.deepEqual(manifest.boxes.map((b) => [b.name, b.nvda]), [["w2", "2026.1.1"], ["w3", "2026.1.1"], ["w4", "2026.1.1"], ["w8", "2026.3.2"]]);
});

test("two boxes that captured on different versions are inconsistent, and the mismatch names them and no idle box", () => {
  const { agreement } = manifestOf([sent("w2"), sent("w8")]);
  assert.equal(agreement.consistent, false);
  assert.deepEqual(agreement.boxes, ["w2", "w8"]);
  const lines = agreement.mismatches.join("\n");
  assert.match(lines, /screenReaderVersion/);
  assert.match(lines, /w2/);
  assert.match(lines, /w8/);
  assert.doesNotMatch(lines, /w3|w4/);
});

test("a box whose only capture was sent and failed is compared, since its record is kept", () => {
  const { agreement } = manifestOf([sent("w2"), sent("w8", "failed")]);
  assert.deepEqual(agreement.boxes, ["w2", "w8"]);
  assert.equal(agreement.consistent, false);
});

test("a box with no capture that was sent and ended is not compared: failed unsent, skipped, pending or in flight", () => {
  for (const idle of [capture("w8", "failed", { finishedAt: AT }), capture("w8", "skipped"), capture("w8", "pending"), capture("w8", "dispatched", { startedAt: AT })]) {
    const { agreement } = manifestOf([sent("w2"), idle]);
    assert.deepEqual(agreement.boxes, ["w2"], `${idle.status} must not count`);
    assert.equal(agreement.consistent, true, `${idle.status} must not count`);
  }
});

test("a capture one box refused and another took counts the box that took it only", () => {
  const { agreement } = manifestOf([capture("w2", "done", { startedAt: AT, bounces: [{ box: "w8", at: AT, reason: "refused: busy" }] })]);
  assert.deepEqual(agreement.boxes, ["w2"]);
  assert.equal(agreement.consistent, true);
});

test("with no capture ended, every box is compared, as in the manifest written when the job starts", () => {
  const { agreement } = manifestOf([capture("w2", "pending")]);
  assert.deepEqual(agreement.boxes, ["w2", "w3", "w4", "w8"]);
  assert.equal(agreement.consistent, false);
});

test("a box that captured and whose versions were not read makes the job inconsistent, and is not named as compared", () => {
  const { agreement } = manifestOf([sent("w2"), sent("w3"), sent("w9")], { w2: on("2026.1.1"), w3: on("2026.1.1"), w9: null });
  assert.equal(agreement.consistent, false);
  assert.deepEqual(agreement.mismatches, ["w9: captured, but its versions were not read when the job began, so they are compared with nothing"]);
  assert.deepEqual(agreement.boxes, ["w2", "w3"]);
});

test("a box that was not read and captured nothing changes no answer, and is not named as compared", () => {
  const { agreement } = manifestOf([sent("w2")], { ...oneBoxDiffers, w9: null });
  assert.equal(agreement.consistent, true);
  assert.deepEqual(agreement.boxes, ["w2"]);
});

test("a facts job reads no `/health`, so it names no box as compared and finds no mismatch", () => {
  const state: JobStateFile = { version: FACTS_STORE_VERSION, state: "done", boxes: ["w2"], readings: {}, dropped: [], captures: [sent("w2")], notes: [], startedAt: AT };
  const { agreement } = buildManifest({ request: { ...request, version: FACTS_STORE_VERSION, kind: "facts" }, state, pins: { pins: {} } });
  assert.equal(agreement.consistent, true);
  assert.deepEqual(agreement.boxes, []);
});

const stamped = (box: string, workerCode?: string): CaptureEntry => capture(box, "done", { startedAt: AT, finishedAt: AT, ...(workerCode ? { workerCode, captureProtocol: 52 } : {}) });
const began: Record<string, BoxReading> = Object.fromEntries(["w10", "w11"].map((box) => [box, { code: "8f13ea1a2968b657", environment: { screenReaderVersion: "2026.1.1" }, policy: null }]));

test("A11-983: the incident's manifest: captures stamped with another code than the start reading make it inconsistent, one line per box", () => {
  const manifest = manifestOf([stamped("w10", "e0750baae1d7c498"), stamped("w10", "e0750baae1d7c498"), stamped("w11", "e0750baae1d7c498")], began);
  assert.equal(manifest.agreement.consistent, false);
  assert.deepEqual(manifest.agreement.mismatches, ["w10", "w11"].map((box) => `${box}: captured with worker code e0750baae1d7c498, but its /health said 8f13ea1a2968b657 when the job began`));
  assert.deepEqual(manifest.captures.map((c) => [c.workerCode, c.captureProtocol])[0], ["e0750baae1d7c498", 52]);
  assert.equal(manifest.boxes[0]!.workerCode, "8f13ea1a2968b657", "the start reading keeps its meaning");
});

test("A11-983: equal stamps, and captures with no stamp, leave the agreement as it was", () => {
  for (const captures of [[stamped("w10", "8f13ea1a2968b657"), stamped("w11", "8f13ea1a2968b657")], [stamped("w10"), stamped("w11")]]) {
    const { agreement, captures: listed } = manifestOf(captures, began);
    assert.equal(agreement.consistent, true);
    assert.deepEqual(agreement.mismatches, []);
    assert.equal(listed[1]!.workerCode, captures[1]!.workerCode ?? null);
  }
});

test("A11-983: the runner keeps the stamp, and the manifest, status and its --json name the box", async () => {
  const t = harness({ capture: async () => ({ status: 200, json: { environment: { workerCode: "e0750baae1d7c498", captureProtocol: 52 } } }) });
  try {
    const id = t.submit({ kind: "named", names: ["w2"] });
    await t.drain();
    const line = "w2: captured with worker code e0750baae1d7c498, but its /health said c when the job began";
    const manifest = JSON.parse(readFileSync(join(t.store.resultsDir(id), "manifest.json"), "utf8"));
    assert.deepEqual(manifest.agreement.mismatches, [line]);
    assert.equal(manifest.captures[0].captureProtocol, 52);
    const request = t.store.readRequest(id)!;
    assert.ok(request.ok);
    const view = viewJob({ request: request.value, state: t.state(id), cancelled: false, beat: null, now: Date.now() });
    assert.deepEqual(view.stampMismatches, [line]);
    assert.ok(renderView(view).includes(`  ${line}`));
  } finally { t.done(); }
});
