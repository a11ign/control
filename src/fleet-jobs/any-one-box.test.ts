// no-token: captureTimes -- the runner gets `staticResolver` and an injected capture and health read; nothing reaches `resolveDispatch`, `captureTimes` or `gh`.
/**
 * A WAITING JOB HOLDS UP ONLY THE BOXES IT CAN USE (A11-1114). A Runner over a real store AND a real ledger, in temp directories, with made-up boxes,
 * trials and drift, and captures that end when the test says so.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { holderOf, ledgerClaims } from "./claims.ts";
import { staticResolver } from "./fake-fleet.ts";
import { remote } from "./remote.ts";
import { flush, harness, heldCaptures } from "./runner.fixture.ts";
import { NO_BOX_WAIT_MS } from "./runner.ts";
import type { RunnerDeps } from "./runner.ts";
import type { BoxResolver } from "./boxes.ts";
import type { TrialRecord, TrialsRead } from "../fleet-trials.ts";
import { IDLE_STORE_VERSION } from "./types.ts";
import type { Box, BoxRequest, JobRequest } from "./types.ts";

const boxesNamed = (...names: string[]): Box[] => names.map((name) => ({ name, url: `http://127.0.0.1:1/${name}` }));
const named = (...names: string[]): BoxRequest => ({ kind: "named", names });
const count = (n: number): BoxRequest => ({ kind: "count", count: n });
const TRIAL = { layer: "nvda-worker" as const, package: "@a11ign/screenreader-worker", version: "0.38.0", code: "c" };
const record = (box: string): TrialRecord =>
  ({ box, owner: "A11-1104", release: "@a11ign/screenreader-worker@0.38.0", code: "c", core: "7".repeat(40), startedAt: "2026-12-29T05:00:00Z" });
const RETRY_MS = 15_000;
const IDLE = { idleBefore: 1, version: IDLE_STORE_VERSION } as Partial<JobRequest>;

/** A fleet of `names`, `onTrial` of them with a record, and another holder that may sit on some. The clock stands still unless a test moves it. */
function rig(names: string[], onTrial: string[] = [], over: Partial<RunnerDeps> = {}) {
  const captures = heldCaptures();
  const world = { at: Date.UTC(2026, 9, 25, 9, 30), trials: onTrial, drifting: {} as Record<string, string>, unreadable: false };
  const trials = (): TrialsRead => world.unreadable ? { unreadable: "made-up damage" } : { records: world.trials.map(record) };
  const t = harness({ boxes: staticResolver(boxesNamed(...names)), capture: captures.capture, trials, drift: () => world.drifting,
    now: () => world.at, retryQueuedMs: RETRY_MS, sleep: async () => {}, ...over });
  const hold = (boxes: string[], kind: "capture" | "read" = "capture", id = "fj-holder") => {
    assert.ok(t.ledger.tryTake({ id, holder: holderOf(id), kind, label: "another job", boxes }).taken);
  };
  const letGo = (id = "fj-holder") => t.ledger.releaseAll(id);
  const step = async () => { await t.runner.tick(); await flush(); };
  /** Past the wait between two looks at a queued job. */
  const later = async () => { world.at += RETRY_MS; await step(); };
  const stateOf = (id: string) => t.store.readState(id) ? t.state(id) : null;
  const cannotUseOf = (id: string): string[] | undefined => t.ledger.queued().find((w) => w.id === id)?.cannotUse?.slice().sort();
  return { ...t, world, captures, hold, letGo, step, later, stateOf, cannotUseOf };
}

/** A resolver that does not get the boxes `isBusy` says are not ready, as `choose` does with a box that is warming. */
function notReady(names: string[], isBusy: (box: string) => boolean): BoxResolver {
  const inner = staticResolver(boxesNamed(...names));
  return { ...inner, choose: (request, claimed, everyBox) => inner.choose(request, new Set([...claimed, ...names.filter(isBusy)]), everyBox) };
}

test("the queue of 2026-12-29: two jobs naming idle trial boxes are not held up by a job for any one box that can use neither", async () => {
  const t = rig(["w2", "w3", "w6", "w8"], ["w3", "w6", "w8"]);
  t.hold(["w2"]);
  const anyOne = t.submit(count(1));
  const first = t.submit(named("w6"), { trial: TRIAL });
  const second = t.submit(named("w8"), { trial: TRIAL });
  await t.step();
  assert.deepEqual([t.stateOf(first)?.state, t.stateOf(second)?.state, t.stateOf(anyOne)], ["running", "running", null]);
  assert.deepEqual(t.cannotUseOf(anyOne), ["w3", "w6", "w8"]);
  t.done();
});

test("the job for any one box takes the first box put back, ahead of a younger job that could use it", async () => {
  const t = rig(["w2", "w3"], ["w3"]);
  t.hold(["w2"]);
  const older = t.submit(count(1));
  await t.step();
  t.world.trials = [];
  const younger = t.submit(count(1));
  await t.step();
  assert.equal(t.stateOf(younger), null, "w3 is the older job's from the moment it is put back, before that job is next looked at");
  assert.equal(t.cannotUseOf(older), undefined);
  await t.later();
  assert.deepEqual(t.stateOf(older)?.boxes, ["w3"]);
  assert.equal(t.stateOf(younger), null);
  t.done();
});

test("a box put back while a younger job's boxes wake is refused to it, since an older job now reserves it", async () => {
  const inner = staticResolver(boxesNamed("w2", "w3"));
  let putBack = false;
  const boxes: BoxResolver = { ...inner, choose: async (request, claimed, everyBox) => {
    if (putBack) t.world.trials = [];
    return inner.choose(request, claimed, everyBox);
  } };
  const t = rig(["w2", "w3"], ["w3"], { boxes });
  t.hold(["w2"]);
  const older = t.submit(count(1));
  await t.step();
  putBack = true;
  const younger = t.submit(named("w3"), { trial: TRIAL });
  await t.step();
  assert.equal(t.stateOf(younger), null);
  await t.later();
  assert.deepEqual(t.stateOf(older)?.boxes, ["w3"]);
  t.done();
});

for (const n of [1, 2]) {
  test(`a waiting job for ${n} has in cannotUse what is on a trial or drifting now, held or not, grantable or not`, async () => {
    const t = rig(["w2", "w3", "w4"], ["w3"]);
    t.hold(["w2", "w3", "w4"]);
    t.ledger.enqueue({ id: "fj-first", holder: holderOf("fj-first"), kind: "capture", label: "ahead", want: { named: ["w2", "w3", "w4"] }, enqueuedAt: 1 });
    const id = t.submit(count(n));
    await t.step();
    assert.deepEqual(t.cannotUseOf(id), ["w3"]);
    t.world.trials = [];
    t.world.drifting = { w4: "off the manifest: Edge" };
    await t.step();
    assert.deepEqual(t.cannotUseOf(id), ["w4"]);
    t.done();
  });
}

test("records that cannot be read leave a waiting job's cannotUse as it was", async () => {
  const t = rig(["w2", "w3"], ["w3"]);
  t.hold(["w2"]);
  const id = t.submit(count(1));
  await t.step();
  t.world.unreadable = true;
  await t.step();
  assert.deepEqual(t.cannotUseOf(id), ["w3"]);
  assert.match(t.log.join("\n"), /cannot use is not refreshed: .*made-up damage/);
  t.done();
});

test("a running job that waits for more has a box put back out of its cannotUse, and keeps the box it has had in it", async () => {
  const t = rig(["w2", "w3"], ["w3"]);
  const id = t.submit(count(2));
  await t.step();
  assert.deepEqual(t.stateOf(id)?.boxes, ["w2"]);
  // Its look for another box, after which the next is not due for a while.
  await t.step();
  assert.deepEqual(t.cannotUseOf(id), ["w2", "w3"]);
  t.world.trials = [];
  await t.step();
  assert.deepEqual(t.cannotUseOf(id), ["w2"]);
  assert.deepEqual(t.stateOf(id)?.boxes, ["w2"], "before its next look takes w3");
  t.done();
});

test("a running job that waits for more names as holders only those of boxes it can use", async () => {
  const t = rig(["w2", "w3", "w4"], ["w4"]);
  t.hold(["w3"]);
  t.hold(["w4"], "capture", "fj-trial-holder");
  const id = t.submit(count(2));
  await t.step();
  await t.step();
  assert.deepEqual(t.stateOf(id)?.awaiting?.heldBy, [holderOf("fj-holder")]);
  t.done();
});

test("a free box a look did not get is left to younger jobs, and reserved again once it has been leased", async () => {
  let warming = true;
  const t = rig(["w2", "w3"], [], { boxes: notReady(["w2", "w3"], (box) => warming && box === "w2") });
  t.hold(["w3"]);
  const older = t.submit(count(1));
  await t.step();
  assert.deepEqual(t.cannotUseOf(older), ["w2"]);
  t.hold(["w2"], "read", "fj-drift");
  await t.step();
  assert.deepEqual(t.cannotUseOf(older), ["w2"], "a drift check's read says nothing of it");
  t.letGo("fj-drift");
  warming = false;
  t.hold(["w2"], "capture", "fj-other");
  await t.step();
  assert.deepEqual(t.cannotUseOf(older), undefined);
  t.done();
});

test("a box that was parked at a job's look leaves its cannotUse when it is unparked, without another look", async () => {
  let parked = true;
  const inner = staticResolver(boxesNamed("w2", "w3"));
  const boxes: BoxResolver = { ...inner, inventory: async () => [{ name: "w2", ...(parked ? { parked: { since: "2026-12-20", reason: "no answer" } } : {}) }, { name: "w3" }],
    choose: async () => ({ refusal: "no box is ready" }) };
  const t = rig(["w2", "w3"], [], { boxes });
  t.hold(["w3"]);
  const id = t.submit(count(1));
  await t.step();
  assert.deepEqual(t.cannotUseOf(id), ["w2"]);
  parked = false;
  await t.step();
  assert.deepEqual(t.cannotUseOf(id), undefined);
  t.done();
});

test("a count-of-one entry an older service wrote, not partial and with no cannotUse, is corrected at the first tick", async () => {
  const t = rig(["w2", "w3"], ["w3"]);
  t.hold(["w2"]);
  const id = t.submit(count(1));
  const submittedAt = (t.store.readRequest(id) as { value: JobRequest }).value.submittedAt;
  t.ledger.enqueue({ id, holder: holderOf(id), kind: "capture", label: "A11-243", want: { count: 1 }, enqueuedAt: Date.parse(submittedAt) });
  await t.step();
  const entry = t.ledger.queued().find((w) => w.id === id)!;
  assert.deepEqual([entry.partial, entry.cannotUse], [true, ["w3"]]);
  t.done();
});

const ALL_OR_NOTHING: [string, BoxRequest, Partial<JobRequest>][] = [
  ["--all-at-once", count(2), { allAtOnce: true }],
  ["--each-box", count(2), { eachBox: true }],
  ["--idle-before", count(2), IDLE],
  ["ready", { kind: "ready" }, {}],
];

for (const [what, boxes, over] of ALL_OR_NOTHING) {
  test(`an all-or-nothing job (${what}) keeps a younger job off a box it can use, and off no box it cannot`, async () => {
    // w3 is free but, for `ready`, not ready: an all-or-nothing job never gives that up.
    const t = rig(["w2", "w3", "w6"], ["w6"], { boxes: notReady(["w2", "w3", "w6"], (box) => what === "ready" && box === "w3") });
    t.hold(["w2"]);
    const big = t.submit(boxes, over);
    const small = t.submit(named("w3"));
    const trial = t.submit(named("w6"), { trial: TRIAL });
    await t.step();
    assert.deepEqual([t.stateOf(big), t.stateOf(small), t.stateOf(trial)?.state], [null, null, "running"]);
    t.done();
  });
}

test("a large all-or-nothing job is not starved by a stream of one-box jobs", async () => {
  const t = rig(["w2", "w3", "w4"]);
  t.hold(["w2"]);
  const big = t.submit(count(3), { allAtOnce: true });
  const small = [t.submit(count(1)), t.submit(named("w3")), t.submit(count(1))];
  await t.step();
  assert.deepEqual(small.map(t.stateOf), [null, null, null]);
  t.letGo();
  await t.later();
  assert.equal(t.stateOf(big)?.state, "running");
  assert.deepEqual(small.map(t.stateOf), [null, null, null]);
  t.done();
});

test("an all-or-nothing count job does not wait for a busy box it cannot use", async () => {
  const t = rig(["w2", "w3", "w4", "w5"], ["w5"]);
  t.hold(["w5"]);
  const big = t.submit(count(4), { allAtOnce: true });
  await t.step();
  assert.deepEqual(t.stateOf(big)?.boxes, ["w2", "w3", "w4"]);
  t.done();
});

test("`fleet job status` and `lease list` name as waiting on only what is in the way of the job's boxes", async () => {
  const t = rig(["w2", "w3"]);
  t.ledger.enqueue({ id: "fj-far", holder: holderOf("fj-far"), kind: "capture", label: "ahead", want: { count: 1 }, partial: true, cannotUse: ["w3"], enqueuedAt: 1 });
  t.ledger.enqueue({ id: "fj-near", holder: holderOf("fj-near"), kind: "capture", label: "ahead", want: { count: 1 }, partial: true, cannotUse: ["w2"], enqueuedAt: 2 });
  t.hold(["w2"]);
  const id = t.submit(count(1));
  t.ledger.enqueue({ id, holder: holderOf(id), kind: "capture", label: "A11-243", want: { count: 1 }, partial: true, cannotUse: ["w2"], enqueuedAt: 3 });
  const deps = { store: t.store, ledger: t.ledger, known: () => ["w2", "w3"], now: () => t.world.at };
  assert.deepEqual(JSON.parse(remote(["status", id], deps).stdout).queue.waitingOn, [holderOf("fj-near")]);
  const listed = JSON.parse(remote(["lease-list"], deps).stdout).queue as { id: string; waitingOn: string[] }[];
  assert.deepEqual(listed.find((w) => w.id === id)!.waitingOn, [holderOf("fj-near")]);
  t.done();
});

test("a job that needs more boxes than its passes waits for a held one it cannot use now, and does not fail", async () => {
  const t = rig(["w2", "w3", "w4"], ["w4"]);
  t.hold(["w4"]);
  const id = t.submit(count(3), { allAtOnce: true, passes: 3 });
  await t.step();
  assert.equal(t.stateOf(id), null);
  t.world.trials = [];
  t.letGo();
  await t.later();
  assert.deepEqual(t.stateOf(id)?.boxes, ["w2", "w3", "w4"]);
  t.done();
});

test("`lease list` and `status` still answer when a waiting job can use no box at all", async () => {
  for (const over of [{}, { allAtOnce: true as const }]) {
    const t = rig(["w2"], ["w2"]);
    const id = t.submit(count(1), over);
    await t.step();
    const deps = { store: t.store, ledger: t.ledger, known: () => ["w2"], now: () => t.world.at };
    assert.equal(JSON.parse(remote(["status", id], deps).stdout).queue.estimateReason, "no box it can use is known to come free");
    assert.equal(remote(["lease-list"], deps).code, 0);
    t.done();
  }
});

test("the inventory is read once a tick for the waiting places, however many jobs wait", async () => {
  const inner = staticResolver(boxesNamed("w2"));
  let reads = 0;
  const t = rig(["w2"], [], { boxes: { ...inner, inventory: async () => { reads += 1; return inner.inventory(); } } });
  t.hold(["w2"]);
  t.submit(count(1));
  t.submit(count(1));
  await t.step();
  assert.equal(reads, 1);
  await t.step();
  assert.equal(reads, 2);
  t.done();
});

test("a place that already says the right thing is not written again, and one that is only not partial is", async () => {
  const t = rig(["w2", "w3"], ["w3"]);
  t.hold(["w2"]);
  const id = t.submit(count(1));
  await t.step();
  const written = () => t.ledger.queued().find((w) => w.id === id)!;
  const { expiresAt } = written();
  t.world.at += 1_000;
  await t.step();
  assert.equal(written().expiresAt, expiresAt);
  t.ledger.enqueue({ id, holder: holderOf(id), kind: "capture", label: "A11-243", want: { count: 1 }, cannotUse: ["w3"], enqueuedAt: written().enqueuedAt });
  await t.step();
  assert.equal(written().partial, true);
  t.done();
});

test("the place of a cancelled job is left as it is until it is let go", async () => {
  const inner = staticResolver(boxesNamed("w2", "w3"));
  const seen: (string[] | undefined)[] = [];
  let cancelled = "";
  const t = rig(["w2", "w3"], ["w3"], { boxes: { ...inner, choose: async (...args) => {
    seen.push(t.cannotUseOf(cancelled));
    return inner.choose(...args);
  } } });
  t.submit(count(1));
  cancelled = t.submit(count(1));
  t.ledger.enqueue({ id: cancelled, holder: holderOf(cancelled), kind: "capture", label: "A11-243", want: { count: 1 }, partial: true, enqueuedAt: Date.UTC(2026, 9, 25, 9, 0, 2) });
  t.store.markCancelled(cancelled, new Date(t.world.at).toISOString());
  await t.step();
  assert.deepEqual(seen, [undefined]);
  t.done();
});

test("an unreadable ledger has no places to refresh", () => {
  const t = rig(["w2"]);
  writeFileSync(t.ledger.path, "{ not json");
  assert.deepEqual(ledgerClaims(t.ledger).places(), { queued: [], leased: [] });
  t.done();
});

test("A11-1166: with nothing held, a job that has too few boxes for its passes waits for the one on a trial, past the limit", async () => {
  const t = rig(["w2", "w3", "w4"], ["w4"]);
  const id = t.submit(count(3), { allAtOnce: true, passes: 3 });
  await t.step();
  assert.equal(t.stateOf(id), null, "queued");
  t.world.at += NO_BOX_WAIT_MS + 1;
  await t.step();
  assert.equal(t.stateOf(id), null);
  t.world.trials = [];
  await t.later();
  assert.equal(t.stateOf(id)?.state, "running");
  t.done();
});

test("the place an ended job has left behind is left as it is", async () => {
  const t = rig(["w2", "w3"], ["w3"]);
  const id = t.submit(count(1));
  t.ledger.enqueue({ id, holder: holderOf(id), kind: "capture", label: "A11-243", want: { count: 1 }, enqueuedAt: 1 });
  t.store.writeState(id, { version: 1, state: "failed", boxes: [], readings: {}, dropped: [], captures: [], notes: [], startedAt: null });
  t.submit(count(1));
  await t.step();
  assert.equal(t.cannotUseOf(id), undefined);
  t.done();
});
