/**
 * A JOB THAT STARTS ON THE FREE BOXES AND TAKES THE OTHERS AS THEY COME FREE (A11-1065). A Runner over a real store AND a real ledger, in temp
 * directories, with captures that end when the test says so.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { holderOf } from "./claims.ts";
import { signalsOf } from "../fleet-leases/booking.ts";
import { staticResolver } from "./fake-fleet.ts";
import { roomFor, shareWith, startsOnAny, wantedAfter } from "./partial-start.ts";
import { planCaptures, reassign } from "./plan.ts";
import { flush, harness, heldCaptures } from "./runner.fixture.ts";
import { Runner } from "./runner.ts";
import type { RunnerDeps } from "./runner.ts";
import { renderView, viewJob } from "./view.ts";
import type { BoxResolver } from "./boxes.ts";
import type { Box, BoxRequest, CaptureEntry, JobRequest } from "./types.ts";

const boxesNamed = (...names: string[]): Box[] => names.map((name) => ({ name, url: `http://127.0.0.1:1/${name}` }));
const named = (...names: string[]): BoxRequest => ({ kind: "named", names });
const count = (n: number): BoxRequest => ({ kind: "count", count: n });
const pages = (n: number): string[] => Array.from({ length: n }, (_, i) => `https://x.test/p${i}`);
const TEN = ["w01", "w02", "w03", "w04", "w05", "w06", "w07", "w08", "w09", "w10"];

type Rig = ReturnType<typeof rig>;

/** A fleet of `names`, and a way to have another holder sit on some of them. */
function rig(names: string[] = ["w2", "w3", "w4"], over: Partial<RunnerDeps> = {}) {
  const captures = heldCaptures();
  const t = harness({ boxes: staticResolver(boxesNamed(...names)), capture: captures.capture, ...over });
  const hold = (...boxes: string[]) => {
    assert.ok(t.ledger.tryTake({ id: "fj-holder", holder: holderOf("fj-holder"), kind: "capture", label: "another job", boxes }).taken);
  };
  const letGo = () => t.ledger.releaseAll("fj-holder");
  const step = async (runner: Runner = t.runner) => { await runner.tick(); await flush(); };
  /** End captures and tick until every one of `ids` has ended. */
  const finishAll = async (ids: string[], runner: Runner = t.runner) => {
    for (let i = 0; i < 300; i++) {
      await captures.finish();
      await step(runner);
      if (ids.every((id) => ["done", "failed", "cancelled"].includes(t.store.readState(id)?.ok ? t.state(id).state : "queued"))) return;
    }
    assert.fail(`these jobs did not end: ${ids.join(", ")}`);
  };
  return { ...t, captures, hold, letGo, step, finishAll };
}

const passesByBox = (captures: CaptureEntry[]): string[] => captures.map((c) => `${c.page} ${c.box}`);
const assertEveryPassOnce = (t: Rig, id: string, expected: number): void => {
  const done = t.state(id).captures.filter((c) => c.status === "done");
  assert.equal(done.length, expected);
  assert.equal(new Set(done.map((c) => `${c.page} ${c.pass}`)).size, expected, "every page once on every pass");
};
const assertApart = (t: Rig, id: string): void => {
  const seen = passesByBox(t.state(id).captures);
  assert.equal(new Set(seen).size, seen.length, "no page has two passes on one box");
};

test("a job starts on any of its boxes when it is a page job that names two or more or asks for a count, and on all of them otherwise", () => {
  assert.equal(startsOnAny({ boxes: named("a", "b") }), true);
  assert.equal(startsOnAny({ boxes: count(1) }), true, "a count of one needs no head of the line (A11-1114)");
  assert.equal(startsOnAny({ boxes: count(2) }), true);
  for (const request of [
    { boxes: named("a") }, { boxes: { kind: "ready" as const } },
    { boxes: count(2), allAtOnce: true as const }, { boxes: named("a", "b"), everyBox: true as const }, { boxes: count(2), eachBox: true as const },
    { boxes: count(2), idleBefore: 10 }, { boxes: count(2), cases: [] }, { boxes: count(2), kind: "facts" as const },
  ]) assert.equal(startsOnAny(request), false, JSON.stringify(request));
});

test("what a job still waits for is what it asked for, less every box it has had or given up on", () => {
  assert.deepEqual(wantedAfter({ boxes: named("a", "b", "c") }, ["b"]), { count: 2, names: ["a", "c"] });
  assert.deepEqual(wantedAfter({ boxes: count(3) }, ["x", "y"]), { count: 1, names: [] });
  assert.deepEqual(wantedAfter({ boxes: count(2) }, ["x", "y", "z"]), { count: 0, names: [] });
  assert.deepEqual(wantedAfter({ boxes: named("a", "b"), allAtOnce: true }, []), { count: 0, names: [] });
});

test("a joining box takes unsent pages from the box with the most until the two differ by at most one, and never a second pass of its own", () => {
  const captures = planCaptures(pages(5), ["a"], 1);
  captures[0]!.status = "dispatched";
  assert.equal(roomFor(captures, ["a"]), 3, "four unsent on one box: three more boxes could have one");
  shareWith(captures, "b", ["a", "b"]);
  assert.deepEqual([captures.filter((c) => c.box === "a" && c.status === "pending").length, captures.filter((c) => c.box === "b").length], [2, 2]);
  assert.equal(captures[0]!.box, "a", "a page already sent does not move");

  const passes = planCaptures(pages(2), ["a"], 3, true);
  assert.deepEqual(passes.map((c) => c.box), ["a", "", "", "a", "", ""], "a pass that would share a box is held back");
  shareWith(passes, "b", ["a", "b"]);
  assert.deepEqual(passes.map((c) => c.box), ["a", "b", "", "a", "b", ""], "and one box takes one pass of each page");
});

test("reassign with a page no box is free of shares it, holds it back or leaves it, as asked", () => {
  const plan = () => planCaptures(pages(1), ["a", "b"], 2);
  for (const [noBoxApart, box] of [["share", "a"], ["unplace", ""], ["stay", "b"]] as const) {
    const captures = plan();
    reassign(captures, "b", ["a"], { noBoxApart });
    assert.equal(captures[1]!.box, box, noBoxApart);
  }
  const alone = plan();
  reassign(alone, "b", [], { noBoxApart: "unplace" });
  assert.equal(alone[1]!.box, "", "with no box at all it waits");
});

test("a ten-box job with one box held starts on nine, and takes the tenth when its holder lets go", async () => {
  const t = rig(TEN);
  t.hold("w10");
  const id = t.submit(named(...TEN), { pages: pages(30), passes: 2 });
  await t.step();
  assert.deepEqual(t.state(id).boxes, TEN.slice(0, 9));
  assert.deepEqual(t.captures.busy(), TEN.slice(0, 9), "all nine are at work");
  assert.deepEqual(t.state(id).awaiting, { count: 1, boxes: ["w10"], heldBy: [holderOf("fj-holder")] });
  assert.match(renderView(viewJob({ request: (t.store.readRequest(id) as { value: JobRequest }).value, state: t.state(id), cancelled: false, beat: null, now: Date.now() })).join("\n"),
    /^waits for: w10, held by fleet-jobs:fj-holder$/m);

  t.letGo();
  await t.step();
  assert.equal(t.state(id).boxes.length, 10);
  assert.equal(t.state(id).awaiting, undefined);
  assert.ok(t.state(id).joinedAt?.w10, "the state says when it joined");
  await t.captures.finish();
  await t.step();
  assert.ok(t.captures.sent.some((c) => c.box === "w10"), "the tenth captures pages of this job");

  await t.finishAll([id]);
  assert.equal(t.state(id).state, "done");
  assertEveryPassOnce(t, id, 60);
  assertApart(t, id);
  const manifest = t.store.readManifest(id) as { boxes: { name: string; joinedAt?: string }[] };
  assert.deepEqual(manifest.boxes.filter((b) => b.joinedAt).map((b) => b.name), ["w10"]);
  assert.deepEqual(t.ledger.held(), {});
  assert.deepEqual(t.ledger.queued(), []);
  t.done();
});

test("a one-box job behind it, naming a box the big job has, gets it as soon as that box's pages are done", async () => {
  const t = rig();
  t.hold("w4");
  const big = t.submit(named("w2", "w3", "w4"), { pages: pages(12) });
  const small = t.submit(named("w2"));
  await t.step();
  assert.deepEqual(t.state(big).boxes, ["w2", "w3"]);
  assert.equal(t.store.readState(small), null);
  for (let i = 0; i < 6; i++) await t.captures.finish("w2");
  await t.step();
  assert.equal(t.state(small).state, "running", "w2 was let go while the big job still waits for w4");
  assert.equal(t.state(big).state, "running");
  t.letGo();
  await t.finishAll([big, small]);
  t.done();
});

test("a one-box job behind it, naming the held box, has its turn after the older job that names it too", async () => {
  const t = rig();
  t.hold("w4");
  const big = t.submit(named("w2", "w3", "w4"), { pages: pages(12) });
  const small = t.submit(named("w4"));
  await t.step();
  t.letGo();
  await t.step();
  assert.deepEqual(t.state(big).boxes, ["w2", "w3", "w4"], "the box goes to the oldest job that can use it");
  assert.equal(t.store.readState(small), null);
  await t.finishAll([big, small]);
  assert.deepEqual([t.state(big).state, t.state(small).state], ["done", "done"]);
  t.done();
});

/** A count never gets `bad`, as a box that is not ready is never chosen; a job that names it does. */
function countCannotUse(bad: string, fleet: Box[], isBad: () => boolean = () => true): BoxResolver {
  const inner = staticResolver(fleet);
  return { ...inner, choose: (request, claimed, everyBox) => inner.choose(request, request.kind === "count" && isBad() ? new Set([...claimed, bad]) : claimed, everyBox) };
}

test("a count job short of boxes does not hold back a job for a box it cannot use", async () => {
  const t = rig(["w2", "w3", "w4"], { boxes: countCannotUse("w4", boxesNamed("w2", "w3", "w4")) });
  const big = t.submit(count(3), { pages: pages(9) });
  const small = t.submit(named("w4"));
  await t.step();
  assert.deepEqual(t.state(big).boxes, ["w2", "w3"]);
  assert.equal(t.state(small).state, "running");
  await t.finishAll([big, small]);
  t.done();
});

test("a count of ten with eight free starts on eight and grows", async () => {
  const t = rig(TEN);
  t.hold("w09", "w10");
  const id = t.submit(count(10), { pages: pages(30) });
  await t.step();
  assert.equal(t.state(id).boxes.length, 8);
  assert.deepEqual(t.state(id).awaiting, { count: 2, boxes: [], heldBy: [holderOf("fj-holder")] });
  t.letGo();
  await t.step();
  assert.equal(t.state(id).boxes.length, 10);
  await t.finishAll([id]);
  assertEveryPassOnce(t, id, 30);
  t.done();
});

test("a job that needs all its boxes waits for the last: --all-at-once, --every-box, --each-box, --idle-before and a job of cases", async () => {
  const options: Partial<JobRequest>[] = [
    { allAtOnce: true }, { everyBox: true }, { eachBox: true }, { idleBefore: 1 }, { cases: [{ id: "c", url: "https://x.test/c", body: {} }], pages: [] },
  ];
  for (const over of options) {
    const t = rig();
    t.hold("w4");
    const id = t.submit(named("w2", "w3", "w4"), over);
    await t.step();
    assert.equal(t.store.readState(id), null, `${JSON.stringify(over)} starts nothing`);
    assert.deepEqual(t.captures.busy(), []);
    t.done();
  }
});

test("with one free box of two, pass 2 waits for the other, and no page has both passes on one box", async () => {
  const t = rig();
  t.hold("w3");
  const id = t.submit(named("w2", "w3"), { passes: 2 });
  await t.step();
  assert.deepEqual(t.state(id).captures.filter((c) => c.pass === 2).map((c) => c.box), ["", "", "", ""]);
  for (let i = 0; i < 6; i++) { await t.captures.finish(); await t.step(); }
  assert.equal(t.state(id).state, "running", "pass 1 is done, and pass 2 waits");
  assert.equal(t.captures.sent.length, 4);
  assert.deepEqual(t.ledger.leaseOf(id), null, "a box with nothing to do is let go while the job waits");
  const view = viewJob({ request: (t.store.readRequest(id) as { value: JobRequest }).value, state: t.state(id), cancelled: false, beat: null, now: Date.now() });
  assert.equal(view.estimatedFinish, null);
  assert.equal(view.estimate, "unknown: 4 captures wait for another box");
  assert.deepEqual(view.boxes.map((b) => b.box), ["w2"]);
  t.letGo();
  await t.finishAll([id]);
  assertEveryPassOnce(t, id, 8);
  assertApart(t, id);
  t.done();
});

test("when the other box can never come, the passes share the one there is, and the notes say so", async () => {
  const drift: Record<string, string> = {};
  const t = rig(["w2", "w3"], { drift: () => drift });
  t.hold("w3");
  const id = t.submit(named("w2", "w3"), { passes: 2 });
  await t.step();
  drift.w3 = "Edge differs";
  t.letGo();
  await t.finishAll([id]);
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  assert.deepEqual(t.state(id).dropped, [{ box: "w3", reason: "Edge differs" }]);
  assertEveryPassOnce(t, id, 8);
  assert.ok(t.state(id).notes.includes("no other box can come, so two passes of 4 pages share a box"), t.state(id).notes.join("; "));
  t.done();
});

test("a count job that no other box answers stops waiting after noBoxWaitMs, and only then shares", async () => {
  const clock = { at: Date.UTC(2026, 9, 25, 9, 30) };
  const t = rig(["w2", "w3"], { boxes: countCannotUse("w3", boxesNamed("w2", "w3")), now: () => clock.at, noBoxWaitMs: 60_000, retryQueuedMs: 0 });
  const id = t.submit(count(2), { passes: 2 });
  await t.step();
  for (let i = 0; i < 4; i++) { await t.captures.finish(); await t.step(); }
  clock.at += 30_000;
  await t.step();
  assert.equal(t.state(id).stoppedWaiting, undefined);
  clock.at += 31_000;
  await t.finishAll([id]);
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  assert.equal(t.state(id).stoppedWaiting, true);
  assertEveryPassOnce(t, id, 8);
  t.done();
});

test("a count job looks again at a box it could not use after retryQueuedMs, not on every tick", async () => {
  const clock = { at: Date.UTC(2026, 9, 25, 9, 30) };
  let bad = true;
  let asked = 0;
  const fleet = countCannotUse("w3", boxesNamed("w2", "w3"), () => bad);
  const boxes: BoxResolver = { ...fleet, choose: (...args) => { asked += 1; return fleet.choose(...args); } };
  const t = rig(["w2", "w3"], { boxes, now: () => clock.at, retryQueuedMs: 15_000 });
  const id = t.submit(count(2), { pages: pages(8) });
  await t.step();
  await t.step();
  const after = asked;
  await t.step();
  assert.equal(asked, after, "not before the retry time");
  bad = false;
  clock.at += 15_000;
  await t.step();
  assert.deepEqual(t.state(id).boxes, ["w2", "w3"]);
  await t.finishAll([id]);
  t.done();
});

test("a joining box that is drifting or on trial is dropped by name, and the job goes on", async () => {
  const drift: Record<string, string> = {};
  const trials: { box: string; owner: string; release: string; startedAt: string; code: string; core: string }[] = [];
  const t = rig(["w2", "w3", "w4"], { drift: () => drift, trials: () => ({ records: trials }) });
  t.hold("w3", "w4");
  const id = t.submit(named("w2", "w3", "w4"), { pages: pages(9) });
  await t.step();
  drift.w3 = "Edge differs";
  trials.push({ box: "w4", owner: "A11-9", release: "nvda-worker@9.9.9", startedAt: "2026-10-25T09:00:00Z", code: "c9", core: "abc" });
  t.letGo();
  await t.finishAll([id]);
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  assert.deepEqual(t.state(id).boxes, ["w2"]);
  assert.deepEqual(t.state(id).dropped.map((d) => d.box), ["w3", "w4"]);
  assert.match(t.state(id).dropped[1]!.reason, /on A11-9's trial/);
  assertEveryPassOnce(t, id, 9);
  t.done();
});

/** Waking any of `down` fails, as `choose` says it: a named request with none up is refused, and one with some up drops the others. */
function doesNotWake(down: string[], fleet: Box[]): BoxResolver {
  const inner = staticResolver(fleet);
  return { ...inner, async choose(request, claimed, everyBox) {
    if (request.kind !== "named") return inner.choose(request, claimed, everyBox);
    const up = request.names.filter((name) => !down.includes(name));
    if (!up.length) return { refusal: `did not come up when woken: ${request.names.join(", ")}` };
    const choice = await inner.choose({ kind: "named", names: up }, claimed, everyBox);
    if ("refusal" in choice) return choice;
    return { chosen: { ...choice.chosen, dropped: request.names.filter((n) => down.includes(n)).map((name) => ({ ...fleet.find((b) => b.name === name)!, reason: "did not come up when woken" })) } };
  } };
}

test("a joining box that does not wake is dropped by name, and the job goes on", async () => {
  const t = rig(["w2", "w3"], { boxes: doesNotWake(["w3"], boxesNamed("w2", "w3")) });
  t.hold("w3");
  const id = t.submit(named("w2", "w3"));
  await t.step();
  t.letGo();
  await t.finishAll([id]);
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  assert.deepEqual(t.state(id).dropped.map((d) => d.box), ["w3"]);
  assertEveryPassOnce(t, id, 4);
  t.done();
});

test("free boxes that do not wake while another is held leave the job queued, and are in `dropped` when it starts", async () => {
  const t = rig(["w2", "w3"], { boxes: doesNotWake(["w2"], boxesNamed("w2", "w3")) });
  t.hold("w3");
  const id = t.submit(named("w2", "w3"));
  const other = t.submit(named("w2"));
  await t.step();
  await t.step();
  assert.equal(t.store.readState(id), null);
  assert.deepEqual(t.ledger.queued().find((w) => w.id === id)?.want, { named: ["w3"] }, "w2 is no longer reserved for it");
  assert.equal(t.state(other).state, "failed", "so the job behind it was looked at");
  t.letGo();
  await t.finishAll([id]);
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  assert.deepEqual(t.state(id).boxes, ["w3"]);
  assert.deepEqual(t.state(id).dropped.map((d) => d.box), ["w2"]);
  t.done();
});

test("when no box wakes and none is held, the job fails with the reason", async () => {
  const t = rig(["w2", "w3"], { boxes: doesNotWake(["w2", "w3"], boxesNamed("w2", "w3")) });
  const id = t.submit(named("w2", "w3"));
  await t.step();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /did not come up when woken/);
  t.done();
});

test("a job that ends before the held box comes free leaves the queue, and the next waiter gets the box", async () => {
  const t = rig();
  t.hold("w4");
  const big = t.submit(named("w2", "w3", "w4"));
  const small = t.submit(named("w4"));
  await t.step();
  for (let i = 0; i < 4; i++) { await t.captures.finish(); await t.step(); }
  assert.equal(t.state(big).state, "done");
  assert.deepEqual(t.ledger.queued().map((w) => w.id), [small]);
  t.letGo();
  await t.finishAll([small]);
  t.done();
});

test("a job never asks for more boxes than it has unsent pages for", async () => {
  const t = rig();
  t.hold("w3", "w4");
  const id = t.submit(named("w2", "w3", "w4"), { pages: pages(2) });
  await t.step();
  assert.equal(t.state(id).awaiting?.count, 2);
  assert.equal(t.ledger.queued().length, 1);
  await t.captures.finish();
  await t.step();
  assert.deepEqual(t.ledger.queued(), [], "its one page left is on the box it has, so it waits for none");
  assert.equal(t.state(id).awaiting, undefined);
  await t.finishAll([id]);
  t.done();
});

/** A job of two passes with pass 1 done on w2 and pass 2 waiting for w3, which another holds. */
async function waitingWithNothingInFlight(over: Partial<RunnerDeps> = {}) {
  const t = rig(["w2", "w3"], over);
  t.hold("w3");
  const id = t.submit(named("w2", "w3"), { passes: 2 });
  await t.step();
  for (let i = 0; i < 4; i++) { await t.captures.finish(); await t.step(); }
  assert.deepEqual(t.captures.busy(), []);
  return { t, id };
}

test("a cancel is seen while the job waits with nothing in flight", async () => {
  const { t, id } = await waitingWithNothingInFlight();
  t.store.markCancelled(id, new Date().toISOString());
  await t.step();
  await t.runner.settled();
  assert.equal(t.state(id).state, "cancelled");
  assert.deepEqual(t.ledger.queued(), []);
  t.done();
});

test("a stop ends the wait, and the next service goes on waiting, whether its place was kept or had lapsed", async () => {
  for (const lapsed of [false, true]) {
    const { t, id } = await waitingWithNothingInFlight();
    await t.runner.stop();
    assert.equal(t.state(id).state, "running");
    if (lapsed) t.ledger.unqueue(id);
    const next = new Runner(t.deps);
    await t.step(next);
    assert.deepEqual(t.ledger.queued().map((w) => [w.id, w.enqueuedAt]), [[id, Date.parse((t.store.readRequest(id) as { value: JobRequest }).value.submittedAt)]], `lapsed: ${lapsed}`);
    t.letGo();
    await t.finishAll([id], next);
    assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
    assertApart(t, id);
    t.done();
  }
});

test("a resumed job lets go of the boxes it has no page left for", async () => {
  const { t, id } = await waitingWithNothingInFlight();
  await t.runner.stop();
  t.ledger.tryTake({ id, holder: holderOf(id), kind: "capture", label: "A11-243", boxes: ["w2"] });
  const next = new Runner(t.deps);
  await t.step(next);
  assert.equal(t.ledger.leaseOf(id), null);
  await next.stop();
  t.done();
});

test("a lease with no state.json lets go and queues again, also when its place is still there", async () => {
  const t = rig();
  const id = t.submit(named("w2", "w3"));
  t.ledger.enqueue({ id, holder: holderOf(id), kind: "capture", label: "A11-243", want: { named: ["w3"] }, partial: true, enqueuedAt: 1 });
  t.ledger.tryTake({ id, holder: holderOf(id), kind: "capture", label: "A11-243", boxes: ["w2"] });
  await t.step();
  assert.deepEqual(t.state(id).boxes, ["w2", "w3"], "both boxes, not only what the dead service's entry still wanted");
  await t.finishAll([id]);
  t.done();
});

test("a box that leaves while the job waits hands its second passes to the box still to come", async () => {
  const drift: Record<string, string> = {};
  const t = rig(["w2", "w3", "w4"], { drift: () => drift });
  t.hold("w4");
  const id = t.submit(named("w2", "w3", "w4"), { passes: 2 });
  await t.step();
  drift.w3 = "Edge differs";
  await t.step();
  await t.captures.finish();
  await t.step();
  assert.deepEqual(t.state(id).captures.filter((c) => c.status === "failed"), []);
  assertApart(t, id);
  drift.w2 = "Edge differs";
  await t.step();
  await t.captures.finish();
  await t.step();
  assert.equal(t.state(id).state, "running", "its last box left, and it still waits for w4");
  t.letGo();
  await t.finishAll([id]);
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  assert.ok(t.state(id).captures.every((c) => c.status === "done"), "nothing was failed for a box that left");
  t.done();
});

test("when the last box leaves and no other can come, the job fails with the reason", async () => {
  const drift: Record<string, string> = {};
  const t = rig(["w2", "w3"], { drift: () => drift });
  t.hold("w3");
  const id = t.submit(named("w2", "w3"), { passes: 2 });
  await t.step();
  drift.w2 = "Edge differs";
  drift.w3 = "Edge differs";
  await t.step();
  t.letGo();
  await t.finishAll([id]);
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /^no box was left to capture \d+ pages/);
  t.done();
});

test("a waiting count job does not reserve a box it has had and let go", async () => {
  const t = rig(["w2", "w3", "w4"]);
  t.hold("w4");
  const big = t.submit(count(3), { pages: pages(12) });
  await t.step();
  for (let i = 0; i < 6; i++) await t.captures.finish("w2");
  const one = t.submit(count(1), { pages: pages(1) });
  await t.step();
  await t.step();
  assert.equal(t.state(big).state, "running");
  assert.equal(t.state(one).state, "running", "w2 is free and the big job takes no box twice");
  assert.deepEqual(t.state(one).boxes, ["w2"]);
  assert.equal(signalsOf(t.ledger).batchQueued, false, "and auto-off is asked box by box");
  t.letGo();
  await t.finishAll([big, one]);
  t.done();
});

test("a job behind a waiting count job waits for the boxes that one reserves, and does not fail", async () => {
  const clock = { at: Date.UTC(2026, 9, 25, 9, 30) };
  const t = rig(["w2", "w3", "w4"], { boxes: countCannotUse("w4", boxesNamed("w2", "w3", "w4")), now: () => clock.at, noBoxWaitMs: 60_000, retryQueuedMs: 0 });
  // Nothing is leased: w2 and w3 are only reserved, and w4 is one a count cannot use.
  t.ledger.enqueue({ id: "fj-ahead", holder: holderOf("fj-ahead"), kind: "capture", label: "a count job ahead", want: { count: 1 }, partial: true, cannotUse: ["w4"], enqueuedAt: 1 });
  const one = t.submit(count(1), { pages: pages(1) });
  await t.step();
  clock.at += 61_000;
  t.ledger.renew("fj-ahead");
  await t.step();
  assert.equal(t.store.readState(one), null, "w2 and w3 are reserved, not missing");
  t.done();
});

test("a job that fails with captures still waiting for a box records each of them", async () => {
  const drift: Record<string, string> = {};
  const t = rig(["w2", "w3"], { drift: () => drift });
  t.hold("w3");
  const id = t.submit(named("w2", "w3"), { passes: 2 });
  await t.step();
  drift.w2 = "Edge differs";
  drift.w3 = "Edge differs";
  await t.step();
  t.letGo();
  await t.finishAll([id]);
  const left = t.state(id).captures.filter((c) => c.status !== "done");
  assert.ok(left.length && left.every((c) => c.status === "failed"), left.map((c) => c.status).join());
  assert.ok(left.every((c) => t.store.readRecord(id, c.file) !== null));
  t.done();
});

test("a foreign window's page is not sent to the same box again while another box is to come", async () => {
  const captures = heldCaptures();
  const sent: string[] = [];
  const t = rig(["w2", "w3", "w4"], { capture: async (box, body) => {
    if (box.name === "w2" && String(body.url).endsWith("p0")) { sent.push(box.name); return { status: 500, json: { fault: "foreign-window", error: "a window" } }; }
    return captures.capture(box, body);
  } });
  t.hold("w4");
  const id = t.submit(named("w2", "w3", "w4"), { pages: pages(1), passes: 2 });
  await t.step();
  await t.step();
  assert.deepEqual(sent, ["w2"]);
  assert.ok(t.state(id).captures.some((c) => c.box === "" && c.status === "pending"), "it waits for w4");
  t.letGo();
  for (let i = 0; i < 4; i++) { await captures.finish(); await t.step(); }
  assert.equal(t.state(id).state, "done", t.state(id).reason ?? "");
  assert.deepEqual(t.state(id).captures.map((c) => c.status), ["done", "done"]);
  t.done();
});

test("a named box that has left the inventory is dropped by itself when it would join, and fails the job at its start", async () => {
  const gone = new Set<string>();
  const inner = staticResolver(boxesNamed("w2", "w3", "w4"));
  const boxes: BoxResolver = { ...inner, async locate(names) {
    const found = await inner.locate(names.filter((n) => !gone.has(n)));
    return { found: found.found, missing: names.filter((n) => gone.has(n)) };
  } };
  const t = rig(["w2", "w3", "w4"], { boxes });
  t.hold("w3", "w4");
  const id = t.submit(named("w2", "w3", "w4"), { pages: pages(9) });
  await t.step();
  gone.add("w3");
  t.letGo();
  await t.step();
  assert.deepEqual(t.state(id).dropped, [{ box: "w3", reason: "no longer in the inventory" }]);
  assert.deepEqual(t.state(id).boxes, ["w2", "w4"]);
  const late = t.submit(named("w2", "w3"));
  await t.finishAll([id, late]);
  assert.equal(t.state(late).reason, "not in the inventory: w3");
  t.done();
});

test("another job's lease on a box this one has had does not keep it waiting for ever", async () => {
  const clock = { at: Date.UTC(2026, 9, 25, 9, 30) };
  const t = rig(["w2", "w3"], { boxes: countCannotUse("w3", boxesNamed("w2", "w3")), now: () => clock.at, noBoxWaitMs: 60_000, retryQueuedMs: 0 });
  const id = t.submit(count(2), { passes: 2 });
  await t.step();
  for (let i = 0; i < 4; i++) { await t.captures.finish(); await t.step(); }
  t.hold("w2");
  await t.step();
  clock.at += 61_000;
  t.ledger.renew("fj-holder");
  await t.step();
  assert.equal(t.state(id).stoppedWaiting, true);
  t.letGo();
  await t.finishAll([id]);
  t.done();
});

test("a job that ends while a box is still waking for it leaves no place in the queue behind", async () => {
  const inner = countCannotUse("w3", boxesNamed("w2", "w3"));
  let wake: () => void = () => {};
  let slow = false;
  const boxes: BoxResolver = { ...inner, async choose(request, claimed, everyBox) {
    if (slow) await new Promise<void>((resolve) => { wake = resolve; });
    return inner.choose(request, claimed, everyBox);
  } };
  const t = rig(["w2", "w3"], { boxes });
  const id = t.submit(count(2), { pages: pages(3) });
  await t.step();
  slow = true;
  const tick = t.runner.tick();
  await flush();
  for (let i = 0; i < 3; i++) { await t.captures.finish(); await flush(); }
  assert.equal(t.state(id).state, "done");
  wake();
  await tick;
  const after = t.ledger.read();
  assert.ok(after.ok);
  assert.deepEqual(after.ledger.queue, []);
  t.done();
});

test("auto-off keeps a box a waiting count job may use, and not one it cannot", () => {
  const t = rig();
  t.ledger.enqueue({ id: "fj-c", holder: holderOf("fj-c"), kind: "capture", label: "a count job", want: { count: 2 }, partial: true, cannotUse: ["w4"], enqueuedAt: 1 });
  assert.deepEqual(["w2", "w4"].map((box) => signalsOf(t.ledger).leasePending(box)), [true, false]);
  t.done();
});

test("a resumed job whose box is gone holds its second passes back for the box still to come", async () => {
  const gone = new Set<string>();
  const inner = staticResolver(boxesNamed("w2", "w3", "w4"));
  const boxes: BoxResolver = { ...inner, async locate(names) {
    const found = await inner.locate(names.filter((n) => !gone.has(n)));
    return { found: found.found, missing: names.filter((n) => gone.has(n)) };
  } };
  const t = rig(["w2", "w3", "w4"], { boxes });
  t.hold("w4");
  const id = t.submit(named("w2", "w3", "w4"), { pages: pages(3), passes: 2 });
  await t.step();
  const stopped = t.runner.stop();
  await t.captures.finish();
  await stopped;
  gone.add("w2");
  const next = new Runner(t.deps);
  await t.step(next);
  assertApart(t, id);
  assert.ok(t.state(id).captures.some((c) => c.box === ""), "held for w4, not shared on w3");
  t.letGo();
  await t.finishAll([id], next);
  assertEveryPassOnce(t, id, 6);
  assertApart(t, id);
  t.done();
});
