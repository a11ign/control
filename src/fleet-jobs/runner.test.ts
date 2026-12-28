/**
 * THE SERVICE LOOP, IN PROCESS (A11-243): a Runner over a real store in a temp directory, with the capture and the health read handed in. These show
 * what a job does; `service.test.ts` shows it across a real process, a kill and a restart.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { staticResolver } from "./fake-fleet.ts";
import { BOXES, PAGES, harness, tick } from "./runner.fixture.ts";
import { RE_CAPTURED } from "./runner.ts";
import { newJobId } from "./store.ts";
import { STORE_VERSION } from "./types.ts";

test("a job runs every page on every pass to a record, then is done with a manifest", async () => {
  const t = harness();
  const id = t.submit({ kind: "count", count: 2 }, { passes: 2 });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.equal(state.captures.length, 8);
  assert.ok(state.captures.every((c) => c.status === "done" && c.httpStatus === 200));
  const files = readdirSync(t.store.resultsDir(id)).sort();
  assert.equal(files.length, 9, "eight records and the manifest");
  assert.ok(files.includes("manifest.json"));
  const record = JSON.parse(readFileSync(join(t.store.resultsDir(id), state.captures[0]!.file), "utf8"));
  assert.deepEqual(Object.keys(record).sort(), ["capture", "capturedAt", "status", "worker"], "fleet_capture.mjs's shape");
  assert.equal(record.worker, "w2");
  const manifest = JSON.parse(readFileSync(join(t.store.resultsDir(id), "manifest.json"), "utf8"));
  assert.equal(manifest.state, "done");
  assert.ok(manifest.finishedAt && manifest.startedAt);
  assert.equal(manifest.captures.length, 8);
  t.done();
});

test("the two passes of a page are captured on two different boxes", async () => {
  const t = harness();
  const id = t.submit({ kind: "count", count: 3 }, { passes: 2 });
  await t.drain();
  for (const page of PAGES) {
    const boxes = t.state(id).captures.filter((c) => c.page === page).map((c) => c.box);
    assert.equal(new Set(boxes).size, 2, `${page}: ${boxes}`);
  }
  t.done();
});

test("a capture that fails is a record and the job goes on to done", async () => {
  const t = harness({ capture: async (box, body) => ({ status: body.url === PAGES[1] ? 400 : 200, json: body.url === PAGES[1] ? { error: "page refused" } : {} }) });
  const id = t.submit({ kind: "count", count: 2 });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.deepEqual(state.captures.map((c) => c.status), ["done", "failed", "done", "done"]);
  assert.equal(state.captures[1]!.error, "page refused");
  const record = JSON.parse(readFileSync(join(t.store.resultsDir(id), state.captures[1]!.file), "utf8"));
  assert.equal(record.status, 400, "the failure is in the record, as fleet_capture.mjs writes it");
  assert.equal(state.dropped.length, 0, "a page that errors is the page's, not the box's");
  t.done();
});

test("a connection that fails is a record naming the worker and never its address", async () => {
  const t = harness({ capture: async (box) => { throw Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:1 (${box.url})`), { code: "ECONNREFUSED" }); } });
  const id = t.submit({ kind: "count", count: 2 });
  await t.drain();
  const record = JSON.parse(readFileSync(join(t.store.resultsDir(id), t.state(id).captures[0]!.file), "utf8"));
  assert.equal(record.status, 0);
  assert.match(record.capture.error, /^w2: connect ECONNREFUSED w2:1/);
  assert.ok(!JSON.stringify(record).includes("127.0.0.1"));
  t.done();
});

test("a box that fails three captures in a row leaves the job: its unsent pages move to the other box, its lease is freed, and the job is done", async () => {
  const t = harness({ capture: async (box) => box.name === "w2" ? { status: 500, json: { error: "worker wedged" } } : { status: 200, json: {} } });
  const id = t.submit({ kind: "count", count: 2 }, { pages: [...PAGES, "https://x.test/e", "https://x.test/f", "https://x.test/g", "https://x.test/h"] });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done", state.reason ?? "");
  assert.equal(state.dropped.length, 1);
  assert.equal(state.dropped[0]!.box, "w2");
  assert.match(state.dropped[0]!.reason, /3 captures in a row failed on it; the last: worker wedged/);
  const onW2 = state.captures.filter((c) => c.box === "w2");
  assert.deepEqual(onW2.map((c) => c.status), ["failed", "failed", "failed"], "only the three it tried failed");
  assert.equal(state.captures.filter((c) => c.box === "w3").length, 5, "the fourth page of its share moved to w3");
  assert.ok(state.captures.filter((c) => c.box === "w3").every((c) => c.status === "done"));
  assert.deepEqual(t.ledger.held(), {}, "both leases are gone");
  t.done();
});

test("a success between faults resets the count", async () => {
  let n = 0;
  const t = harness({ capture: async () => ({ status: ++n % 3 === 0 ? 200 : 500, json: { error: "x" } }) });
  const id = t.submit({ kind: "count", count: 1 }, { pages: [...PAGES, "https://x.test/e", "https://x.test/f"] });
  await t.drain();
  assert.deepEqual(t.state(id).dropped, []);
  assert.equal(t.state(id).state, "done");
  t.done();
});

test("a job with no box left fails, naming each box dropped and why", async () => {
  const t = harness({ capture: async () => ({ status: 503, json: { error: "down" } }) });
  const id = t.submit({ kind: "count", count: 2 }, { pages: [...PAGES, "https://x.test/e", "https://x.test/f", "https://x.test/g", "https://x.test/h"] });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "failed");
  assert.match(state.reason ?? "", /no box was left to capture \d+ pages/);
  assert.match(state.reason ?? "", /w2: 3 captures in a row failed on it; the last: down/);
  assert.match(state.reason ?? "", /w3: 3 captures in a row failed/);
  assert.equal(JSON.parse(readFileSync(join(t.store.resultsDir(id), "manifest.json"), "utf8")).state, "failed");
  t.done();
});

test("more passes than boxes fails the job at start, in words, and writes a state", async () => {
  const t = harness();
  const id = t.submit({ kind: "ready" }, { passes: 4 });
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /4 passes need 4 different boxes and only 3 are given/);
  t.done();
});

test("a cancelled job stops sending pages; the capture already on a box ends and is kept", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started: string[] = [];
  const t = harness({ capture: async (box, body) => { started.push(body.url as string); await gate; return { status: 200, json: {} }; } });
  const id = t.submit({ kind: "count", count: 2 });
  await t.runner.tick();
  await tick();
  assert.equal(started.length, 2, "one capture in flight on each box");
  t.store.markCancelled(id, new Date().toISOString());
  release();
  await t.runner.settled();
  const state = t.state(id);
  assert.equal(state.state, "cancelled");
  assert.deepEqual(state.captures.map((c) => c.status), ["done", "done", "pending", "pending"], "the two in flight ended and are kept; nothing else was sent");
  assert.equal(started.length, 2);
  assert.equal(readdirSync(t.store.resultsDir(id)).filter((f) => f !== "manifest.json").length, 2);
  assert.match(state.reason ?? "", /cancelled/);
  t.done();
});

test("a queued job that is cancelled never starts, and says so", async () => {
  const t = harness();
  const id = t.submit();
  t.store.markCancelled(id, new Date().toISOString());
  await t.drain();
  assert.equal(t.state(id).state, "cancelled");
  assert.deepEqual(t.asked, []);
  t.done();
});

test("two jobs never run on the same box at once: the second waits until the first ends, then runs", async () => {
  const t = harness();
  const first = t.submit({ kind: "named", names: ["w2", "w3"] }, { allAtOnce: true });
  const second = t.submit({ kind: "named", names: ["w3", "w4"] }, { allAtOnce: true });
  await t.runner.tick();
  assert.equal(t.store.readState(second), null, "the second is still queued while the first holds w3");
  assert.equal(t.state(first).state, "running");
  await t.runner.settled();
  await t.runner.tick();
  await t.runner.settled();
  assert.equal(t.state(first).state, "done");
  assert.equal(t.state(second).state, "done");
  assert.ok([...t.peak.values()].every((n) => n === 1), `no box held two captures at once: ${[...t.peak]}`);
  const lastOfFirst = Math.max(...t.state(first).captures.map((c) => Date.parse(c.finishedAt!)));
  const firstOfSecond = Math.min(...t.state(second).captures.map((c) => Date.parse(c.startedAt!)));
  assert.ok(firstOfSecond >= lastOfFirst, "the second began after the first ended");
  t.done();
});

test("a job of `ready` takes the boxes no other job holds", async () => {
  const t = harness();
  const first = t.submit({ kind: "named", names: ["w2"] });
  const second = t.submit({ kind: "ready" });
  await t.runner.tick();
  assert.deepEqual(t.state(second).boxes, ["w3", "w4"]);
  await t.runner.settled();
  assert.equal(t.state(first).state, "done");
  t.done();
});

test("a counted job that cannot have its count waits while another job holds boxes, and starts when it has them", async () => {
  const t = harness();
  const first = t.submit({ kind: "count", count: 2 }, { allAtOnce: true });
  const second = t.submit({ kind: "count", count: 2 }, { allAtOnce: true });
  await t.runner.tick();
  assert.equal(t.store.readState(second), null, "only one box is free, and two were asked for");
  await t.runner.settled();
  await t.drain();
  assert.equal(t.state(first).state, "done");
  assert.equal(t.state(second).state, "done");
  assert.equal(t.state(second).boxes.length, 2);
  t.done();
});

test("an unreadable request.json fails the job with the reason; it is not skipped", async () => {
  const t = harness();
  const id = newJobId();
  mkdirSync(join(t.dir, id));
  writeFileSync(join(t.dir, id, "request.json"), "{ not json");
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /request\.json is unreadable/);
  t.done();
});

test("a file of a version the service does not know fails the job and names the version", async () => {
  const t = harness();
  const id = t.submit();
  const path = join(t.dir, id, "request.json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), version: 7 }));
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /request\.json is store version 7, and this service reads version 1/);
  t.done();
});

test("an unreadable state.json is moved aside and the job fails with the reason", async () => {
  const t = harness();
  const id = t.submit();
  writeFileSync(join(t.dir, id, "state.json"), JSON.stringify({ version: 7, state: "running" }));
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /state\.json is store version 7/);
  assert.ok(readFileSync(join(t.dir, id, "state.unreadable.json"), "utf8").includes('"version":7'), "the file of the unknown version is kept");
  t.done();
});

/** A job as a service killed mid-capture leaves it: `a` and `b` have records, `c` was sent, `d` was not. */
function interrupted(t: ReturnType<typeof harness>): string {
  const id = t.submit({ kind: "count", count: 2 });
  const captures = PAGES.map((page, i) => ({ page, pass: 1, file: `${"abcd"[i]}.p1.json`, box: i % 2 ? "w3" : "w2",
    status: (["done", "done", "dispatched", "pending"] as const)[i]!, startedAt: new Date(1000 * i).toISOString() }));
  for (const c of captures.slice(0, 2)) {
    t.store.writeRecord(id, c.file, { capturedAt: "2026-10-25T09:00:00.000Z", worker: c.box, status: 200, capture: { before: "the restart" } });
  }
  t.store.writeState(id, { version: STORE_VERSION, state: "running", boxes: ["w2", "w3"], readings: {}, dropped: [], captures, notes: [], startedAt: "2026-10-25T09:00:00.000Z" });
  return id;
}

test("a job running at a restart is resumed: its records are kept, the capture that was sent is taken again and says so", async () => {
  const t = harness();
  const id = interrupted(t);
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.deepEqual(t.asked.map((a) => a.page).sort(), [PAGES[2], PAGES[3]], "the two finished pages are not captured again");
  assert.deepEqual(state.captures.map((c) => c.note), [undefined, undefined, RE_CAPTURED, undefined]);
  const kept = JSON.parse(readFileSync(join(t.store.resultsDir(id), "a.p1.json"), "utf8"));
  assert.deepEqual(kept.capture, { before: "the restart" });
  const retaken = JSON.parse(readFileSync(join(t.store.resultsDir(id), "c.p1.json"), "utf8"));
  assert.equal(retaken.note, RE_CAPTURED);
  assert.match(state.notes.join("\n"), /resumed after a service restart/);
  t.done();
});

test("the re-capture waits for the box to stop being busy with the capture the dead service sent it", async () => {
  let polls = 0;
  const t = harness({ health: async () => ({ busy: ++polls < 4, code: "c" }), busyWaitMs: 10_000 });
  const id = interrupted(t);
  await t.drain();
  assert.equal(t.state(id).state, "done");
  assert.ok(polls >= 4, `the box was asked ${polls} times`);
  t.done();
});

test("a box that is still busy after the wait gets the capture anyway, and the record says so", async () => {
  const t = harness({ health: async () => ({ busy: true }), busyWaitMs: 5 });
  const id = interrupted(t);
  await t.drain();
  assert.match(t.state(id).captures[2]!.note ?? "", /still reported busy/);
  t.done();
});

test("a stop that comes while a job's boxes are waking starts no job: it stays queued and its boxes are let go", async () => {
  let woke!: () => void;
  const waking = new Promise<void>((resolve) => { woke = resolve; });
  let asked = false;
  const fleet = staticResolver(BOXES);
  const t = harness({ boxes: { ...fleet, choose: async (...args) => { asked = true; await waking; return fleet.choose(...args); } } });
  const id = t.submit();
  const looking = t.runner.tick();
  for (let i = 0; i < 50 && !asked; i++) await tick();
  assert.ok(asked, "the boxes are waking");
  const stopped = t.runner.stop();
  woke();
  await Promise.all([looking, stopped]);
  assert.equal(t.store.readState(id), null, "it has no state, so it is queued");
  const held = t.ledger.read();
  assert.ok(held.ok && held.ledger.leases.length === 0, JSON.stringify(held));
  assert.deepEqual(t.asked, []);
  t.done();
});

test("a stop that comes while a re-capture waits for its box sends nothing, and leaves that capture to the next service", async () => {
  const t = harness({ health: async () => ({ busy: true, code: "c" }), busyWaitMs: 60_000, busyPollMs: 1 });
  const id = interrupted(t);
  await t.runner.tick();
  await tick();
  await t.runner.stop();
  assert.ok(!t.asked.some((a) => a.page === PAGES[2]), `sent after the stop: ${JSON.stringify(t.asked)}`);
  assert.notEqual(t.state(id).captures[2]!.status, "done");
  t.done();
});

test("a resumed job whose box has left the inventory drops it and finishes on the others", async () => {
  const t = harness({ boxes: staticResolver(BOXES.filter((b) => b.name !== "w3")) });
  const id = interrupted(t);
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.deepEqual(state.dropped.map((d) => d.box), ["w3"]);
  assert.match(state.dropped[0]!.reason, /no longer in the inventory/);
  assert.equal(state.captures.filter((c) => c.status === "pending").length, 0);
  t.done();
});

test("a graceful stop lets the captures in flight end and be recorded, and the next start re-captures nothing", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const t = harness({ capture: async (box, body) => { await gate; return { status: 200, json: { page: body.url } }; } });
  const id = t.submit({ kind: "count", count: 2 });
  await t.runner.tick();
  await tick();
  const stopped = t.runner.stop();
  release();
  await stopped;
  const state = t.state(id);
  assert.equal(state.state, "running", "a stopped service leaves the job running, to be resumed");
  assert.deepEqual(state.captures.map((c) => c.status), ["done", "done", "pending", "pending"], "nothing is left dispatched");
  const resent: string[] = [];
  const second = harness({ store: t.store, capture: async (box, body) => { resent.push(body.url as string); return { status: 200, json: { page: body.url } }; } });
  await second.drain();
  assert.equal(t.state(id).state, "done");
  assert.ok(t.state(id).captures.every((c) => c.note === undefined), "no capture was taken again");
  assert.deepEqual(resent.sort(), [PAGES[2], PAGES[3]], "only the two pages that were never sent");
  t.done();
});

test("a store that cannot write a record fails the job with the reason, after the captures in flight have ended, and frees its boxes", async () => {
  const t = harness();
  const real = t.store.writeRecord.bind(t.store);
  let writes = 0;
  t.store.writeRecord = (id, file, record) => { if (++writes === 1) throw new Error("ENOSPC: no space left on device"); real(id, file, record); };
  const id = t.submit({ kind: "count", count: 2 });
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /internal error: .*ENOSPC/);
  assert.deepEqual(t.ledger.held(), {}, "the job let go of its boxes");
  assert.equal(t.state(id).captures.filter((c) => c.status === "done").length, 1, "the other box's capture in flight ended and is recorded before the job gave up");
  t.done();
});

// ---------------------------------------------------------------------------------------------------------
// A11-673: a trial job may use a named box whose only difference from the manifest is the trial release's worker code.

function gated() {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  return { gate, open };
}
async function ticks(times: number): Promise<void> { for (let i = 0; i < times; i++) await tick(); }

const TRIAL = { layer: "nvda-worker" as const, package: "@a11ign/screenreader-worker", version: "0.19.0", code: "trialcode0019" };
const CODE_DRIFT = "off the manifest: Worker code is trialcode0019, the manifest wants manifestcode15";
const onTrialCode = async () => ({ busy: false, code: TRIAL.code, environment: {}, policy: {} });

test("A11-673: a trial job starts on and keeps a named box whose only difference is the trial's worker code, and its manifest says the trial", async () => {
  const drift = { w2: CODE_DRIFT, w3: CODE_DRIFT };
  const fields = { w2: ["Worker code"], w3: ["Worker code"] };
  const t = harness({ drift: () => drift, driftFields: () => fields, health: onTrialCode });
  const id = t.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2, trial: TRIAL });
  await t.drain();
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  assert.deepEqual(t.state(id).boxes, ["w2", "w3"]);
  assert.equal(t.state(id).dropped.length, 0, "the drift record is read again while the job runs and neither box is let go");
  const manifest = JSON.parse(readFileSync(join(t.store.resultsDir(id), "manifest.json"), "utf8"));
  assert.deepEqual(manifest.trial, TRIAL);
  t.done();
});

test("A11-673: the same boxes fail a job without a trial, as before (a trial is not a second manifest)", async () => {
  const drift = { w2: CODE_DRIFT, w3: CODE_DRIFT };
  const t = harness({ drift: () => drift, driftFields: () => ({ w2: ["Worker code"], w3: ["Worker code"] }), health: onTrialCode });
  const id = t.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2 });
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /w2 is off the manifest: Worker code is trialcode0019.*a box that differs from the manifest is out of capture/);
  t.done();
});

test("A11-673: a trial job's start leaves the drift record as it was, so a job without a trial submitted after it still fails on the same box", async () => {
  const drift = { w2: CODE_DRIFT, w3: CODE_DRIFT };
  const t = harness({ drift: () => drift, driftFields: () => ({ w2: ["Worker code"], w3: ["Worker code"] }), health: onTrialCode });
  const trial = t.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2, trial: TRIAL });
  await t.drain();
  assert.equal(t.state(trial).state, "done");
  assert.deepEqual(Object.keys(drift), ["w2", "w3"], "the reader's own record is not edited");
  const plain = t.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2 });
  await t.drain();
  assert.equal(t.state(plain).state, "failed");
  t.done();
});

test("A11-673: a trial job does not start on a box with another difference, or one serving another code", async () => {
  const drift = { w2: CODE_DRIFT, w3: `${CODE_DRIFT}; Edge is 155, the manifest wants 156` };
  const t = harness({ drift: () => drift, driftFields: () => ({ w2: ["Worker code"], w3: ["Worker code", "Edge"] }), health: onTrialCode });
  const other = t.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2, trial: TRIAL });
  await t.drain();
  assert.equal(t.state(other).state, "failed");
  assert.match(t.state(other).reason ?? "", /w3 differs from the manifest in more than the worker code \(Edge\)/);
  const wrongCode = harness({ drift: () => ({}), driftFields: () => ({}), health: async () => ({ busy: false, code: "manifestcode15", environment: {}, policy: {} }) });
  const id = wrongCode.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2, trial: TRIAL });
  await wrongCode.drain();
  assert.equal(wrongCode.state(id).state, "failed");
  assert.match(wrongCode.state(id).reason ?? "", /w2 serves worker code manifestcode15, not the trial's trialcode0019/);
  t.done();
  wrongCode.done();
});

test("A11-673: a trial job waits for a box that does not answer yet, instead of failing on a reading it could not make", async () => {
  let answering = false;
  const t = harness({ drift: () => ({}), driftFields: () => ({}), health: async () => answering ? { busy: false, code: TRIAL.code, environment: {}, policy: {} } : (null as never) });
  const id = t.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2, trial: TRIAL });
  await t.drain();
  assert.equal(t.store.readState(id), null, "no state yet: the job is still queued");
  assert.deepEqual(t.ledger.held(), {}, "and holds no box");
  answering = true;
  await t.drain();
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  t.done();
});

test("A11-731: a trial job of `ready` takes every box that carries the release, and leaves out one that serves other code or differs in more than the worker code", async () => {
  // w2 and w3 carry the trial; w4 is on the manifest's code and so is not on the trial (trialBoxRefusal says so).
  const drift = { w2: CODE_DRIFT, w3: CODE_DRIFT };
  const fields = { w2: ["Worker code"], w3: ["Worker code"] };
  const health = async (box: { name: string }) => ({ busy: false, code: box.name === "w4" ? "manifestcode15" : TRIAL.code, environment: {}, policy: {} });
  const t = harness({ drift: () => drift, driftFields: () => fields, health });
  const id = t.submit({ kind: "ready" }, { passes: 2, trial: TRIAL });
  await t.drain();
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  assert.deepEqual([...t.state(id).boxes].sort(), ["w2", "w3"]);
  t.done();
});

test("A11-731: a trial job of a count never takes a box that is not on the trial, and with none on it fails naming why", async () => {
  const none = harness({ health: async () => ({ busy: false, code: "manifestcode15", environment: {}, policy: {} }) });
  const id = none.submit({ kind: "count", count: 2 }, { passes: 2, trial: TRIAL });
  await none.drain();
  assert.equal(none.state(id).state, "failed");
  none.done();
  const drift = { w2: CODE_DRIFT };
  const some = harness({ drift: () => drift, driftFields: () => ({ w2: ["Worker code"] }), health: async (box: { name: string }) => ({ busy: false, code: box.name === "w2" ? TRIAL.code : "manifestcode15", environment: {}, policy: {} }) });
  const one = some.submit({ kind: "count", count: 1 }, { passes: 1, trial: TRIAL });
  await some.drain();
  assert.deepEqual(some.state(one).boxes, ["w2"]);
  some.done();
});

test("A11-673: a trial box that gains another difference while the job runs leaves it, and one that keeps only the worker code stays", async () => {
  const drift: Record<string, string> = {};
  const fields: Record<string, string[]> = {};
  const g = gated();
  const t = harness({ drift: () => drift, driftFields: () => fields, health: onTrialCode, capture: async () => { await g.gate; return { status: 200, json: {} }; } });
  const id = t.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2, trial: TRIAL });
  await t.runner.tick();
  await ticks(10);
  drift.w2 = CODE_DRIFT; fields.w2 = ["Worker code"];
  drift.w3 = `${CODE_DRIFT}; Windows is x`; fields.w3 = ["Worker code", "Windows"];
  await ticks(10);
  g.open();
  await t.runner.settled();
  assert.deepEqual(t.state(id).dropped.map((d) => d.box), ["w3"], "only the box with a second difference leaves");
  t.done();
});

test("A11-813: a trial job that names an NVDA starts on and keeps boxes that differ in the worker code and NVDA, by the NVDA their /health says", async () => {
  const drift = { w2: CODE_DRIFT, w3: CODE_DRIFT };
  const fields = { w2: ["Worker code", "NVDA"], w3: ["Worker code", "NVDA"] };
  const health = (nvda: string) => async () => ({ busy: false, code: TRIAL.code, environment: { screenReaderVersion: nvda }, policy: {} });
  const trial = { ...TRIAL, nvda: "2026.3.2" };
  for (const boxes of [{ kind: "named" as const, names: ["w2", "w3"] }, { kind: "count" as const, count: 2 }]) {
    const t = harness({ drift: () => drift, driftFields: () => fields, health: health("2026.3.2") });
    const id = t.submit(boxes, { passes: 2, trial });
    await t.drain();
    assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
    assert.equal(t.state(id).dropped.length, 0, "the drift record is read again while the job runs and neither box is let go");
    t.done();
  }
  const other = harness({ drift: () => drift, driftFields: () => fields, health: health("2026.1.1") });
  const id = other.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2, trial });
  await other.drain();
  assert.equal(other.state(id).state, "failed");
  assert.match(other.state(id).reason ?? "", /w2 runs NVDA 2026\.1\.1, not the trial's 2026\.3\.2/);
  other.done();
});
