// no-token: captureTimes -- the runner gets `staticResolver` and an injected capture and health read; nothing reaches `resolveDispatch`, `captureTimes` or `gh`.
/** A11-983: a job without `--trial` is given no box with a trial record, and leaves one it holds. Real store and ledger, no box. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOXES, harness } from "./runner.fixture.ts";
import { staticResolver } from "./fake-fleet.ts";
import { readTrialsHere } from "../fleet-trials-here.ts";
import type { TrialRecord, TrialsRead } from "../fleet-trials.ts";
import { FACTS_STORE_VERSION } from "./types.ts";

const RECORD: TrialRecord = { box: "w3", owner: "A11-932", release: "@a11ign/screenreader-worker@0.30.7", code: "c", core: "7".repeat(40), startedAt: "2026-12-24T11:18:00Z" };
const onTrial = (): TrialsRead => ({ records: [RECORD] });
const TRIAL = { layer: "nvda-worker" as const, package: "@a11ign/screenreader-worker", version: "0.30.7", code: "c" };

test("A11-983: unreadable trial records keep a job queued and say why; no trial file starts it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trials-"));
  const path = join(dir, "trials.json");
  const t = harness({ trials: () => readTrialsHere(path) });
  try {
    writeFileSync(path, "{oops");
    const id = t.submit({ kind: "named", names: ["w3"] });
    await t.drain();
    assert.equal(t.store.readState(id), null);
    assert.match(t.log.join("\n"), /the trial records cannot be read: .*trials\.json is not JSON/);
    rmSync(path);
    await t.drain();
    assert.equal(t.state(id).state, "done");
  } finally { t.done(); rmSync(dir, { recursive: true, force: true }); }
});

test("A11-983: a trial job still starts on the box with the record, and a facts job still reads it", async () => {
  const read: string[] = [];
  const t = harness({ trials: onTrial, readFacts: async (box) => { read.push(box.name); throw new Error("asked"); } });
  try {
    const trial = t.submit({ kind: "named", names: ["w3"] }, { trial: TRIAL });
    await t.drain();
    assert.equal(t.state(trial).state, "done", t.state(trial).reason ?? "");
    assert.deepEqual([...new Set(t.asked.map((a) => a.box))], ["w3"]);
    t.submit({ kind: "named", names: ["w3"] }, { kind: "facts", version: FACTS_STORE_VERSION, pages: [], body: {} });
    await t.drain();
    assert.deepEqual(read, ["w3"]);
  } finally { t.done(); }
});

test("A11-983: a `ready` job leaves a box with a record out of its pool", async () => {
  const t = harness({ trials: onTrial });
  try {
    const id = t.submit({ kind: "ready" });
    await t.drain();
    assert.deepEqual(t.state(id).boxes, ["w2", "w4"]);
  } finally { t.done(); }
});

test("A11-983: a job that fails for want of a box says which are on trial", async () => {
  let clock = Date.parse("2026-12-24T11:25:00Z");
  const t = harness({ trials: () => ({ records: BOXES.map(({ name }) => ({ ...RECORD, box: name })) }), now: () => clock, noBoxWaitMs: 1000 });
  try {
    // A count job: a `ready` one waits for a box on a trial with no limit (A11-1166, `ready-short-of-passes.test.ts`).
    const id = t.submit({ kind: "count", count: 1 });
    await t.drain();
    assert.equal(t.store.readState(id), null);
    clock += 2000;
    await t.drain();
    assert.equal(t.state(id).state, "failed");
    assert.match(t.state(id).reason ?? "", /; w2 is on A11-932's trial of .*; w4 is on A11-932's trial of /);
  } finally { t.done(); }
});

test("A11-983: a record written while the job's boxes woke stops the take", async () => {
  let records: TrialRecord[] = [];
  const inner = staticResolver(BOXES);
  const t = harness({ trials: () => ({ records }), boxes: { ...inner, choose: async (...args) => {
    const chosen = await inner.choose(...args);
    records = [RECORD];
    return chosen;
  } } });
  try {
    const id = t.submit({ kind: "named", names: ["w3"] });
    await t.runner.tick();
    await t.runner.settled();
    assert.equal(t.store.readState(id), null);
    assert.deepEqual(t.ledger.held(), {});
  } finally { t.done(); }
});

test("A11-983: a running job without a trial leaves a box that gains a record, and its pages go to the others", async () => {
  let records: TrialRecord[] = [];
  const t = harness({ trials: () => ({ records }), capture: async (box) => {
    if (box.name === "w3") records = [RECORD];
    return { status: 200, json: {} };
  } });
  try {
    const id = t.submit({ kind: "named", names: ["w2", "w3"] });
    await t.drain();
    const state = t.state(id);
    assert.equal(state.state, "done", state.reason ?? "");
    assert.deepEqual(state.dropped.map((d) => d.box), ["w3"]);
    assert.match(state.dropped[0]!.reason, /^on A11-932's trial of /);
    assert.equal(state.captures.filter((c) => c.box === "w3").length, 1, "only the capture already sent");
  } finally { t.done(); }
});
