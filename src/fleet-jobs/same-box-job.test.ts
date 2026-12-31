/**
 * TWO JOBS, THE SECOND WITH `--same-box-as` THE FIRST (A11-1119). A Runner over a real store AND a real ledger, in temp directories, with captures that end
 * when the test says so.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { holderOf } from "./claims.ts";
import { staticResolver } from "./fake-fleet.ts";
import { HANDED_ON_FAULT } from "./page-faults.ts";
import { flush, harness, heldCaptures } from "./runner.fixture.ts";
import { Runner } from "./runner.ts";
import type { CaptureResult, RunnerDeps } from "./runner.ts";
import { meanCaptureMs, queueViewOf } from "./queue-view.ts";
import { remote } from "./remote.ts";
import { renderView, standingLine, viewJob } from "./view.ts";
import { SAME_BOX_STORE_VERSION } from "./types.ts";
import type { Box, BoxRequest, JobRequest } from "./types.ts";

const boxesNamed = (...names: string[]): Box[] => names.map((name) => ({ name, url: `http://127.0.0.1:1/${name}` }));
const named = (...names: string[]): BoxRequest => ({ kind: "named", names });
const count = (n: number): BoxRequest => ({ kind: "count", count: n });
const pages = (n: number): string[] => Array.from({ length: n }, (_, i) => `https://x.test/p${i}`);
const PAGE = pages(12);
const ALL = ["w2", "w3", "w4"];

type Rig = ReturnType<typeof rig>;

/** A fleet of `names`, with a drift record the test can write in. */
function rig(names: string[] = ALL, over: Partial<RunnerDeps> = {}) {
  const captures = heldCaptures();
  const drifting: Record<string, string> = {};
  const t = harness({ boxes: staticResolver(boxesNamed(...names)), capture: captures.capture, drift: () => drifting, ...over });
  const step = async (runner: Runner = t.runner) => { await runner.tick(); await flush(); };
  const follow = (source: string, request: Partial<JobRequest> = {}): string => {
    const read = t.store.readRequest(source);
    assert.ok(read?.ok);
    const { boxes, pages: theirs, passes } = read.value;
    return t.submit(boxes, { version: SAME_BOX_STORE_VERSION, sameBoxAs: source, pages: theirs, passes, ...request });
  };
  const ended = (id: string): boolean => ["done", "failed", "cancelled"].includes(t.store.readState(id) ? t.state(id).state : "queued");
  /** End captures and tick until every one of `ids` has ended; `check` is run after every step. */
  const finishAll = async (ids: string[], { boxes, runner = t.runner, check = () => {} }: { boxes?: string[]; runner?: Runner; check?: () => void } = {}) => {
    for (let i = 0; i < 300 && !ids.every(ended); i++) {
      if (boxes) for (const box of boxes) await captures.finish(box);
      else await captures.finish();
      await step(runner);
      check();
      if (boxes && !captures.busy().some((box) => boxes.includes(box))) return;
    }
  };
  return { ...t, captures, drifting, step, follow, ended, finishAll };
}

/** Where each page and pass of a job was captured. */
const placed = (t: Rig, id: string): string[] => t.state(id).captures.map((c) => `${c.page} ${c.pass} ${c.box}`).sort();
const statuses = (t: Rig, id: string): string[] => [...new Set(t.state(id).captures.map((c) => c.status))];
const movedOf = (t: Rig, id: string) => (t.state(id).moved ?? []).map((m) => `${m.page} ${m.pass} ${m.from} ${m.to} (${m.reason})`);
const view = (t: Rig, id: string) => {
  const request = t.store.readRequest(id);
  assert.ok(request?.ok);
  const state = t.store.readState(id);
  return viewJob({ request: request.value, state: state?.ok ? state.value : null, cancelled: false, beat: null, now: 0, sourceState: "running" });
};

/** The pages `box` could be sent now: the source's unsent ones on it, else the follower's whose source capture that box has ended. */
function owed(t: Rig, box: string, first: string, second: string): number {
  const source = t.state(first).captures.filter((c) => c.box === box);
  const left = source.filter((c) => c.status === "pending" || c.status === "dispatched").length;
  if (left) return left;
  const done = new Set(t.store.readState(second) ? t.state(second).captures.filter((c) => c.status === "done").map((c) => `${c.page} ${c.pass}`) : []);
  return source.filter((c) => !done.has(`${c.page} ${c.pass}`)).length;
}

test("two jobs over three boxes with one slow page: no box is idle while it has a page left, and the quick boxes finish the second job meanwhile", async () => {
  const t = rig();
  const first = t.submit(named(...ALL), { pages: PAGE });
  const second = t.follow(first);
  await t.step();
  const noneIdle = () => {
    for (const box of ALL) if (owed(t, box, first, second)) assert.ok(t.captures.busy().includes(box), `${box} is idle with a page left`);
  };
  noneIdle();
  // w3 stays on its first page.
  await t.finishAll([first, second], { boxes: ["w2", "w4"], check: noneIdle });
  assert.deepEqual(t.captures.busy(), ["w3"]);
  const quick = t.state(second).captures.filter((c) => c.box === "w2" || c.box === "w4");
  assert.equal(quick.length, 8);
  assert.deepEqual([...new Set(quick.map((c) => c.status))], ["done"]);
  assert.deepEqual(statuses(t, first).sort(), ["dispatched", "done", "pending"]);
  assert.equal(view(t, second).estimate, `unknown: 4 captures wait for the box that reads each in ${first}`);
  await t.finishAll([first, second], { check: noneIdle });
  assert.deepEqual([statuses(t, first), statuses(t, second)], [["done"], ["done"]]);
  assert.deepEqual(placed(t, second), placed(t, first));
  assert.equal(t.state(second).moved, undefined);
  t.done();
});

test("the old way, for contrast: with --all-at-once the quick boxes stand idle until the slow page ends", async () => {
  const t = rig();
  const first = t.submit(named(...ALL), { pages: PAGE, allAtOnce: true });
  t.submit(named(...ALL), { pages: PAGE, allAtOnce: true });
  await t.step();
  for (let i = 0; i < 8; i++) { await t.captures.finish("w2"); await t.captures.finish("w4"); await t.step(); }
  assert.deepEqual(t.captures.busy(), ["w3"]);
  assert.equal(t.state(first).state, "running");
  t.done();
});

test("each page and pass has the same box in both jobs, with two passes and a box that joins the first job late", async () => {
  const t = rig();
  assert.ok(t.ledger.tryTake({ id: "fj-holder", holder: holderOf("fj-holder"), kind: "capture", label: "another job", boxes: ["w4"] }).taken);
  const first = t.submit(named(...ALL), { pages: PAGE, passes: 2 });
  const second = t.follow(first);
  await t.step();
  assert.equal(t.store.readState(second), null, "queued until it takes its first box");
  t.ledger.releaseAll("fj-holder");
  await t.step();
  await t.finishAll([first, second]);
  assert.deepEqual([t.state(first).state, t.state(second).state], ["done", "done"]);
  assert.ok(t.state(first).joinedAt?.w4, "w4 joined the first job late");
  assert.deepEqual(placed(t, second), placed(t, first));
  t.done();
});

test("a box the first job drops after it read a page: the second job reads that page on another box and says so", async () => {
  const t = rig();
  const first = t.submit(named(...ALL), { pages: pages(6) });
  await t.step();
  await t.captures.finish("w3");
  t.drifting.w3 = "off the manifest";
  await t.step();
  await t.finishAll([first]);
  delete t.drifting.w3;
  const second = t.follow(first);
  await t.step();
  await t.finishAll([second]);
  assert.equal(t.state(second).state, "done");
  // w3 read its first page and had its second in flight when it was dropped: both count as read by it.
  const moved = [1, 4].map((i) => ({ page: pages(6)[i]!, box: t.state(second).captures.find((c) => c.page === pages(6)[i])!.box }));
  assert.ok(moved.every((m) => m.box !== "w3"));
  assert.deepEqual(movedOf(t, second), moved.map((m) => `${m.page} 1 w3 ${m.box} (w3 dropped: off the manifest)`));
  for (const m of moved) assert.ok(renderView(view(t, second)).includes(`not on the same box: ${m.page} pass 1 was read by w3, goes to ${m.box} (w3 dropped: off the manifest)`));
  assert.deepEqual((t.store.readManifest(second) as { moved: unknown }).moved, t.state(second).moved);
  assert.equal((t.store.readManifest(second) as { sameBoxAs: string }).sameBoxAs, first);
  t.done();
});

test("a box the second job cannot have at its start is dropped, and its pages are read elsewhere", async () => {
  const t = rig();
  const first = t.submit(named(...ALL), { pages: pages(6) });
  await t.step();
  await t.finishAll([first]);
  t.drifting.w3 = "off the manifest";
  const second = t.follow(first);
  await t.step();
  await t.finishAll([second]);
  assert.equal(t.state(second).state, "done");
  assert.deepEqual(t.state(second).dropped, [{ box: "w3", reason: "off the manifest" }]);
  assert.ok(t.state(second).captures.every((c) => c.box !== "w3" && c.status === "done"));
  assert.deepEqual((t.state(second).moved ?? []).map((m) => [m.page, m.from]), [[pages(6)[1], "w3"], [pages(6)[4], "w3"]]);
  t.done();
});

test("a box the second job loses part-way hands over the page it had not sent", async () => {
  const t = rig();
  const first = t.submit(named(...ALL), { pages: pages(6) });
  await t.step();
  await t.finishAll([first]);
  const second = t.follow(first);
  await t.step();
  assert.deepEqual(t.captures.busy(), ALL);
  t.drifting.w3 = "off the manifest";
  await t.step();
  await t.finishAll([second]);
  assert.equal(t.state(second).state, "done");
  assert.deepEqual(t.state(second).captures.filter((c) => c.box === "w3").map((c) => c.page), [pages(6)[1]], "the capture in flight is kept");
  assert.deepEqual((t.state(second).moved ?? []).map((m) => [m.page, m.from, m.reason]), [[pages(6)[4], "w3", "w3 dropped: off the manifest"]]);
  t.done();
});

test("a first job cancelled half-way: what it never sent is read all the same, and said", async () => {
  const t = rig();
  const first = t.submit(named(...ALL), { pages: pages(6) });
  const second = t.follow(first);
  await t.step();
  t.store.markCancelled(first, new Date().toISOString());
  await t.finishAll([first]);
  await t.finishAll([second]);
  assert.equal(t.state(first).state, "cancelled");
  assert.equal(t.state(second).state, "done", t.state(second).reason ?? "");
  assert.deepEqual(statuses(t, second), ["done"]);
  assert.deepEqual((t.state(second).moved ?? []).map((m) => [m.page, m.from, m.reason]),
    pages(6).slice(3).map((page) => [page, null, `${first} ended without sending it`]));
  assert.match(renderView(view(t, second)).join("\n"), /pass 1 was read by no box, goes to w\d \(.* ended without sending it\)/);
  t.done();
});

test("a first job cancelled before it named any box leaves the second with none, and it fails saying so", async () => {
  const t = rig();
  const first = t.submit(count(2), { pages: pages(4) });
  const second = t.follow(first);
  t.store.markCancelled(first, new Date().toISOString());
  await t.step();
  await t.step();
  assert.equal(t.state(second).state, "failed");
  assert.equal(t.state(second).reason, `no box was left to capture it (${first} ended without a box)`);
  t.done();
});

test("every box lost fails the second job with why", async () => {
  const t = rig(["w2"]);
  const first = t.submit(named("w2"), { pages: pages(3) });
  await t.step();
  await t.finishAll([first]);
  const second = t.follow(first);
  await t.step();
  t.drifting.w2 = "off the manifest";
  await t.step();
  await t.finishAll([second]);
  assert.equal(t.state(second).state, "failed");
  assert.equal(t.state(second).reason, "2 captures had no box left to go to (w2: off the manifest)");
  assert.deepEqual(statuses(t, second).sort(), ["done", "failed"]);
  t.done();
});

test("a service restarted while the second job waits, and again while it captures, loses nothing", async () => {
  const t = rig();
  const first = t.submit(named(...ALL), { pages: PAGE });
  const second = t.follow(first);
  await t.step();
  await t.captures.finish("w2");
  for (let i = 0; i < 3; i++) await t.captures.finish("w2");
  await t.step();
  const restart = async (runner: Runner): Promise<Runner> => {
    const stopped = runner.stop();
    await t.captures.finish();
    await stopped;
    const next = new Runner(t.deps);
    await t.step(next);
    return next;
  };
  assert.deepEqual(t.state(second).boxes, ["w2"]);
  const again = await restart(t.runner);
  const last = await restart(again);
  await t.finishAll([first, second], { runner: last });
  assert.deepEqual([t.state(first).state, t.state(second).state], ["done", "done"]);
  assert.deepEqual(placed(t, second), placed(t, first));
  t.done();
});

test("a younger job does not take a box between the first job's share and the second's", async () => {
  const t = rig(["w2", "w3"]);
  const first = t.submit(named("w2", "w3"), { pages: pages(4) });
  const second = t.follow(first);
  const younger = t.submit(named("w2"), { pages: pages(1) });
  await t.step();
  await t.finishAll([first, second], { boxes: ["w2"] });
  assert.equal(t.state(second).captures.filter((c) => c.box === "w2" && c.status === "done").length, 2);
  await t.finishAll([first, second, younger]);
  assert.ok(t.state(younger).startedAt! >= t.state(second).captures.find((c) => c.box === "w2")!.startedAt!);
  assert.deepEqual(placed(t, second), placed(t, first));
  t.done();
});

test("an older job that names a box takes it between the two shares", async () => {
  const t = rig(["w2", "w3"]);
  const first = t.submit(named("w2", "w3"), { pages: pages(4) });
  const older = t.submit(named("w2"), { pages: ["https://x.test/older"] });
  const second = t.follow(first);
  await t.step();
  await t.captures.finish("w2");
  await t.captures.finish("w2");
  await t.step();
  await t.step();
  assert.deepEqual(t.captures.sent.filter((s) => s.box === "w2").map((s) => s.page), [pages(4)[0], pages(4)[2], "https://x.test/older"]);
  assert.equal(t.store.readState(second), null);
  await t.finishAll([first, older, second]);
  assert.deepEqual(placed(t, second), placed(t, first));
  t.done();
});

test("a refused capture and a foreign window stay on their box, where an ordinary job would hand them on", async () => {
  for (const answer of [{ status: 429, json: { error: "a capture is already in progress" } }, { status: 500, json: { error: "a window in front", fault: HANDED_ON_FAULT.FOREIGN_WINDOW } }]) {
    const asked: string[] = [];
    let first = "";
    const t = harness({ boxes: staticResolver(boxesNamed("w2", "w3")), capture: async (box, body): Promise<CaptureResult> => {
      asked.push(`${box.name} ${body.url as string}`);
      const bad = body.url === pages(2)[1] && first !== "" && asked.filter((a) => a === `${box.name} ${body.url as string}`).length === 2;
      return bad ? answer : { status: 200, json: {} };
    } });
    first = t.submit(named("w2", "w3"), { pages: pages(2) });
    const second = t.submit(named("w2", "w3"), { pages: pages(2), version: SAME_BOX_STORE_VERSION, sameBoxAs: first });
    for (let i = 0; i < 6; i++) { await t.drain(); await flush(); }
    const entry = t.state(second).captures.find((c) => c.page === pages(2)[1])!;
    assert.deepEqual([entry.box, entry.status, entry.bounces?.map((b) => b.box)], ["w3", "done", ["w3"]], String(answer.status));
    assert.equal(t.state(second).moved, undefined);
    t.done();
  }
});

test("the first job takes back a box the second had let go of, and the second takes it again for the late page", async () => {
  const t = rig(["w2", "w3"]);
  const first = t.submit(named("w2", "w3"), { pages: pages(4) });
  const second = t.follow(first);
  await t.step();
  // w2 does its two pages for the first job, then its two for the second, while w3 is on its first.
  await t.finishAll([first, second], { boxes: ["w2"] });
  assert.equal(t.state(second).captures.filter((c) => c.box === "w2" && c.status === "done").length, 2);
  // w3 leaves the first job: its unsent page goes to w2, which had been let go of by both.
  t.drifting.w3 = "off the manifest";
  await t.step();
  delete t.drifting.w3;
  await t.finishAll([first, second]);
  const late = t.state(first).captures.find((c) => c.page === pages(4)[3])!;
  assert.deepEqual([late.box, late.status], ["w2", "done"]);
  assert.deepEqual([t.state(second).state, placed(t, second).filter((line) => line.startsWith(pages(4)[3]!))], ["done", [`${pages(4)[3]} 1 w2`]]);
  assert.deepEqual(t.state(second).boxes, ["w2"], "taken twice, named once");
  t.done();
});

test("a box that leaves the first job while the second holds its others: the first waits for them and loses no page", async () => {
  const t = rig(["w2", "w3"]);
  const first = t.submit(named("w2", "w3"), { pages: pages(4) });
  const second = t.follow(first);
  await t.step();
  await t.captures.finish("w2");
  await t.captures.finish("w2");
  await t.step();
  assert.deepEqual(t.captures.busy(), ["w2", "w3"], "w2 is on the second job's page now");
  t.drifting.w3 = "off the manifest";
  await t.step();
  delete t.drifting.w3;
  await t.finishAll([first, second]);
  assert.deepEqual([t.state(first).state, statuses(t, first)], ["done", ["done"]]);
  assert.deepEqual([t.state(second).state, statuses(t, second)], ["done", ["done"]]);
  t.done();
});

test("a first job's page slower than the wait for a box does not make the second give up", async () => {
  let now = Date.UTC(2026, 9, 25, 9, 0, 0);
  const t = rig(["w2", "w3"], { now: () => now, noBoxWaitMs: 1000 });
  const first = t.submit(named("w2", "w3"), { pages: pages(2) });
  const second = t.follow(first);
  await t.step();
  await t.captures.finish("w2");
  await t.step();
  await t.captures.finish("w2");
  for (let i = 0; i < 3; i++) { now += 5000; await t.step(); }
  assert.equal(t.state(second).state, "running");
  assert.equal(t.state(second).stoppedWaiting, undefined);
  assert.deepEqual(t.state(second).dropped, []);
  await t.finishAll([first, second]);
  assert.deepEqual(placed(t, second), placed(t, first));
  t.done();
});

test("once the first job has ended, a box that cannot be had for the wait is given up on and its pages move", async () => {
  let now = Date.UTC(2026, 9, 25, 9, 0, 0);
  let silent = false;
  const trial = { layer: "l", package: "p", version: "1.0.0", code: "c" } as unknown as JobRequest["trial"];
  const t = rig(["w2", "w3"], { now: () => now, noBoxWaitMs: 1000, health: async (box) => silent && box.name === "w3" ? null : { busy: false, code: "c", environment: {}, policy: {} } });
  const first = t.submit(named("w2", "w3"), { pages: pages(2) });
  await t.step();
  await t.finishAll([first]);
  const second = t.follow(first, { trial });
  silent = true;
  await t.step();
  await t.captures.finish("w2");
  for (let i = 0; i < 3; i++) { now += 5000; await t.step(); }
  await t.finishAll([second]);
  assert.equal(t.state(second).state, "done", t.state(second).reason ?? "");
  assert.deepEqual(t.state(second).dropped.map((d) => d.box), ["w3"]);
  assert.match(t.state(second).dropped[0]!.reason, /^it could not be had for /);
  assert.deepEqual((t.state(second).moved ?? []).map((m) => [m.from, m.to]), [["w3", "w2"]]);
  t.done();
});

test("a queued second job's place names the first job's boxes, stays partial, and says what it waits for", async () => {
  const t = rig();
  const first = t.submit(named("w2", "w3"), { pages: pages(2) });
  const second = t.follow(first);
  await t.step();
  await t.step();
  const entry = t.ledger.queued().find((w) => w.id === second)!;
  assert.deepEqual([entry.want, entry.partial], [{ named: ["w2", "w3"] }, true]);
  const status = view(t, second);
  assert.match(standingLine({ ...status, queue: queueViewOf({ ledger: t.ledger, store: t.store, now: Date.now(), fleet: ALL }, second) }), new RegExp(`same box as:? .*${first}|waits for .*${first}`));
  assert.ok(renderView(status).includes(`same box as: ${first} (running)`));
  t.done();
});

test("a second job whose first asked for a count and has not started names no box, and its start is unknown", async () => {
  const t = rig(["w2"]);
  assert.ok(t.ledger.tryTake({ id: "fj-holder", holder: holderOf("fj-holder"), kind: "capture", label: "another job", boxes: ["w2"] }).taken);
  const first = t.submit(count(1), { pages: pages(1) });
  const second = t.follow(first);
  await t.step();
  assert.deepEqual(t.ledger.queued().find((w) => w.id === second)!.want, { named: [] });
  assert.equal(meanCaptureMs(t.store), null);
  const queue = queueViewOf({ ledger: t.ledger, store: t.store, now: Date.now(), fleet: ["w2"] }, second)!;
  assert.deepEqual([queue.estimatedStart, queue.estimateReason], [null, `which boxes it takes is decided by ${first}, which has not said yet`]);
  assert.equal(standingLine({ ...view(t, second), queue }), `queued on 0 of 1 box, place 2 of 2; waits for ${first} (running)`);
  const listed = remote(["lease-list"], { store: t.store, ledger: t.ledger, known: () => ["w2"] });
  assert.equal(listed.code, 0, listed.stderr);
  t.done();
});

test("a second job of a second job reads each page where the first did, and a job already done can be followed", async () => {
  const t = rig();
  const first = t.submit(named(...ALL), { pages: pages(6) });
  const second = t.follow(first);
  const third = t.follow(second);
  await t.step();
  await t.finishAll([first, second, third]);
  assert.deepEqual([placed(t, second), placed(t, third)], [placed(t, first), placed(t, first)]);
  const later = t.follow(first, { pages: pages(6).slice(2, 4) });
  await t.step();
  await t.finishAll([later]);
  assert.deepEqual(placed(t, later), placed(t, first).filter((line) => line.startsWith(pages(6)[2]!) || line.startsWith(pages(6)[3]!)));
  t.done();
});

test("three passes with one box done long before the others: the second job starts on it and is not refused for its passes", async () => {
  const t = rig();
  const first = t.submit(named(...ALL), { pages: pages(3), passes: 3 });
  const second = t.follow(first);
  await t.step();
  await t.finishAll([first, second], { boxes: ["w2"] });
  assert.equal(t.state(second).state, "running");
  assert.deepEqual(t.state(second).boxes, ["w2"]);
  await t.finishAll([first, second]);
  assert.deepEqual(placed(t, second), placed(t, first));
  t.done();
});

/** `submit` on the control plane, with a service that is running. */
function submitter(t: Rig) {
  const now = Date.UTC(2026, 9, 25, 12);
  writeFileSync(t.store.servicePath(), JSON.stringify({ pid: 1, commit: "c", startedAt: new Date(now).toISOString(), heartbeatAt: new Date(now).toISOString() }));
  return (over: Record<string, unknown>) => remote(["submit"], { store: t.store, ledger: t.ledger, now: () => now, known: () => ALL,
    stdin: () => JSON.stringify({ label: "A11-1119", pages: pages(2), body: {}, freeze: null, submittedBy: "t@h", ...over }) });
}

test("submit gives the second job the first's boxes and passes, store version 5, and a place that names them", () => {
  const t = rig();
  const submit = submitter(t);
  const first = t.submit(named("w2", "w3"), { pages: pages(3), passes: 2 });
  const reply = submit({ sameBoxAs: first });
  assert.equal(reply.code, 0, reply.stderr);
  const { id } = JSON.parse(reply.stdout) as { id: string };
  const stored = t.store.readRequest(id);
  assert.ok(stored?.ok);
  const { version, boxes, passes, sameBoxAs, pages: asked } = stored.value;
  assert.deepEqual([version, boxes, passes, sameBoxAs, asked], [SAME_BOX_STORE_VERSION, named("w2", "w3"), 2, first, pages(2)]);
  assert.deepEqual(t.ledger.queued().find((w) => w.id === id)!.want, { named: ["w2", "w3"] });
  t.done();
});

test("submit refuses a second job that cannot follow the one it names, each in a sentence naming the cause", async () => {
  const t = rig();
  const submit = submitter(t);
  const good = t.submit(named("w2", "w3"), { pages: pages(2) });
  const cases = t.submit(named("w2"), { cases: [{ id: "c", url: "https://x.test/c", body: {} }] });
  const facts = t.submit(named("w2"), { kind: "facts" });
  const each = t.submit(named("w2"), { eachBox: true });
  const cancelled = t.submit(named("w2"), { pages: pages(2) });
  t.store.markCancelled(cancelled, new Date().toISOString());
  const unreadable = t.submit(named("w2"), { version: 99 as JobRequest["version"] });
  const none = "fj-20250101T000000Z-000000";
  const refusals: [Record<string, unknown>, string][] = [
    [{ sameBoxAs: "x" }, '--same-box-as takes a job ID (fj-<time>-<hex>), not "x"'],
    [{ sameBoxAs: none }, `--same-box-as ${none}: there is no such job`],
    [{ sameBoxAs: unreadable }, `--same-box-as ${unreadable} cannot be read`],
    [{ sameBoxAs: cases }, `--same-box-as ${cases} is a job of cases: capture them again with fleet job recapture`],
    [{ sameBoxAs: facts }, `--same-box-as ${facts} is a facts job, which captures no page`],
    [{ sameBoxAs: each }, `--same-box-as ${each} is an --each-box job: submit it again with --each-box and the same box names`],
    [{ sameBoxAs: cancelled }, `--same-box-as ${cancelled} ended without capturing any page`],
    [{ sameBoxAs: good, passes: 2 }, `--passes 2 is more than the 1 of ${good}`],
    [{ sameBoxAs: good, pages: pages(3) }, `--same-box-as ${good} has no page ${pages(3)[2]}`],
    [{ sameBoxAs: good, boxes: count(2) }, "--same-box-as cannot be used with --boxes: the job it names decides the boxes"],
    [{ sameBoxAs: good, everyBox: true }, "--same-box-as cannot be used with --every-box: the job it names decides the boxes"],
  ];
  for (const [payload, why] of refusals) {
    const reply = submit(payload);
    assert.deepEqual([reply.code, reply.stderr], [2, `${why}\n`]);
  }
  t.done();
});

test("the status and the manifest show why a job was submitted with --all-at-once, and say when an older one gave no reason", async () => {
  const t = rig();
  const told = t.submit(named("w2"), { pages: pages(1), allAtOnce: true, allAtOnceReason: "one reading of every box" });
  const older = t.submit(named("w3"), { pages: pages(1), allAtOnce: true });
  const plain = t.submit(named("w4"), { pages: pages(1) });
  await t.step();
  assert.ok(renderView(view(t, told)).includes("all at once: one reading of every box"));
  assert.deepEqual(view(t, told).allAtOnce, { reason: "one reading of every box" });
  assert.ok(renderView(view(t, older)).includes("all at once: no reason was given"));
  assert.ok(renderView(view(t, plain)).every((line) => !line.startsWith("all at once") && !line.startsWith("same box")));
  assert.equal((t.store.readManifest(told) as { allAtOnceReason: string }).allAtOnceReason, "one reading of every box");
  assert.ok(!("allAtOnceReason" in t.store.readManifest(plain)!));
  t.done();
});

/** The first job on w2 and w3, the second on w2 with a page in flight, and the first still on w3 with a page to go. */
async function shared() {
  const t = rig(["w2", "w3"]);
  const first = t.submit(named("w2", "w3"), { pages: pages(4) });
  const second = t.follow(first);
  await t.step();
  await t.captures.finish("w2");
  await t.captures.finish("w2");
  await t.step();
  assert.deepEqual(t.captures.busy(), ["w2", "w3"]);
  return { t, first, second };
}

test("a restart with a box of the first job gone while the second holds its other: the first waits for it and is not failed", async () => {
  const { t, first, second } = await shared();
  const stopped = t.runner.stop();
  t.drifting.w3 = "off the manifest";
  // What was in flight ends; the page w3 still had is moved by the service that comes next.
  await t.captures.finish();
  await stopped;
  const state = t.state(first);
  state.dropped.push({ box: "w3", reason: "off the manifest" });
  state.captures.find((c) => c.box === "w3" && c.status === "pending")!.box = "w3";
  t.store.writeState(first, state);
  assert.ok(t.ledger.tryTake({ id: second, holder: holderOf(second), kind: "capture", label: "A11-243", boxes: ["w2"] }).taken);
  const next = new Runner(t.deps);
  await t.step(next);
  assert.equal(t.state(first).state, "running", t.state(first).reason ?? "");
  await t.finishAll([first, second], { runner: next });
  assert.deepEqual([t.state(first).state, statuses(t, first)], ["done", ["done"]]);
  assert.deepEqual([t.state(second).state, statuses(t, second)], ["done", ["done"]]);
  t.done();
});

test("a box that leaves the first job while a second job of the second holds its others: the first waits and loses no page", async () => {
  const t = rig(["w2", "w3"]);
  const first = t.submit(named("w2", "w3"), { pages: pages(4) });
  const second = t.follow(first);
  const third = t.follow(second);
  await t.step();
  for (let i = 0; i < 4; i++) { await t.captures.finish("w2"); await t.step(); }
  assert.equal(t.state(third).boxes[0], "w2");
  assert.deepEqual(t.captures.busy(), ["w2", "w3"]);
  t.drifting.w3 = "off the manifest";
  await t.step();
  delete t.drifting.w3;
  await t.finishAll([first, second, third]);
  assert.deepEqual([first, second, third].map((id) => [t.state(id).state, statuses(t, id)]), [["done", ["done"]], ["done", ["done"]], ["done", ["done"]]]);
  t.done();
});

test("a free box the first job had let go of is given its pages although the second job holds another", async () => {
  const t = rig(["w2", "w3", "w4"]);
  const first = t.submit(named(...ALL), { pages: pages(6) });
  await t.step();
  for (const box of ["w2", "w4", "w2", "w4"]) await t.captures.finish(box);
  await t.step();
  assert.ok(t.ledger.tryTake({ id: "fj-other", holder: holderOf("fj-other"), kind: "capture", label: "another job", boxes: ["w2"] }).taken);
  t.drifting.w3 = "off the manifest";
  await t.step();
  assert.deepEqual(t.captures.busy(), ["w3", "w4"]);
  assert.deepEqual(t.state(first).captures.filter((c) => c.status === "failed"), []);
  t.done();
});

test("a second job whose source read everything on one box of those it named uses another of them when that box is lost", async () => {
  const t = rig();
  assert.ok(t.ledger.tryTake({ id: "fj-holder", holder: holderOf("fj-holder"), kind: "capture", label: "another job", boxes: ["w3", "w4"] }).taken);
  const first = t.submit(named(...ALL), { pages: pages(2) });
  await t.step();
  await t.finishAll([first]);
  t.ledger.releaseAll("fj-holder");
  t.drifting.w2 = "off the manifest";
  const second = t.follow(first);
  await t.step();
  await t.finishAll([second]);
  assert.equal(t.state(second).state, "done", t.state(second).reason ?? "");
  assert.deepEqual(t.state(second).captures.map((c) => c.box).sort(), ["w3", "w4"]);
  t.done();
});

test("a second job whose box does not answer yet asks for it again no sooner than the retry time", async () => {
  let looks = 0;
  const inner = staticResolver(boxesNamed("w2"));
  const t = rig(["w2"], { now: () => Date.UTC(2026, 9, 25, 9), retryQueuedMs: 60_000, health: async () => null,
    boxes: { ...inner, choose: (...args) => { looks += 1; return inner.choose(...args); } } });
  const first = t.submit(named("w2"), { pages: pages(1) });
  await t.step();
  await t.finishAll([first]);
  looks = 0;
  t.follow(first, { trial: { code: "c" } as unknown as JobRequest["trial"] });
  for (let i = 0; i < 5; i++) await t.step();
  assert.equal(looks, 1);
  t.done();
});

test("a box put back while the second job woke it goes to the older job that could not use it before", async () => {
  const inner = staticResolver(boxesNamed("w2"));
  let putBack = () => {};
  const t = rig(["w2"], { boxes: { ...inner, choose: (...args) => { if (args[0].kind === "named") putBack(); return inner.choose(...args); } } });
  const first = t.submit(named("w2"), { pages: pages(1) });
  await t.step();
  await t.finishAll([first]);
  t.drifting.w2 = "off the manifest";
  const older = t.submit(count(1), { pages: ["https://x.test/older"] });
  const second = t.follow(first, { trial: { code: "c" } as unknown as JobRequest["trial"] });
  putBack = () => { delete t.drifting.w2; };
  await t.step();
  assert.equal(t.store.readState(second), null);
  await t.step();
  assert.deepEqual(t.captures.busy(), ["w2"]);
  assert.equal(t.state(older).state, "running");
  t.done();
});

test("a second job of a `ready` job goes on to the box it could not have at its start", async () => {
  const t = rig(["w2", "w3"]);
  const first = t.submit({ kind: "ready" }, { pages: pages(4) });
  await t.step();
  await t.finishAll([first]);
  assert.ok(t.ledger.tryTake({ id: "fj-holder", holder: holderOf("fj-holder"), kind: "capture", label: "another job", boxes: ["w3"] }).taken);
  const second = t.follow(first);
  await t.step();
  await t.step();
  assert.equal(t.ledger.queued().find((w) => w.id === second)!.partial, true, "its place for w3 stays a partial one");
  t.ledger.releaseAll("fj-holder");
  await t.step();
  await t.finishAll([second]);
  assert.equal(t.state(second).state, "done", t.state(second).reason ?? "");
  assert.deepEqual(placed(t, second), placed(t, first));
  t.done();
});

test("a box that does not answer while the first job still runs is waited for, however long", async () => {
  let now = Date.UTC(2026, 9, 25, 9);
  let silent = false;
  const t = rig(["w2", "w3", "w4"], { now: () => now, noBoxWaitMs: 1000, health: async (box) => silent && box.name === "w3" ? null : { busy: false, code: "c", environment: {}, policy: {} } });
  const first = t.submit(named(...ALL), { pages: pages(3) });
  const second = t.follow(first, { trial: { code: "c" } as unknown as JobRequest["trial"] });
  await t.step();
  await t.captures.finish("w2");
  await t.step();
  await t.captures.finish("w2");
  await t.step();
  assert.equal(t.state(second).state, "running");
  silent = true;
  await t.captures.finish("w3");
  for (let i = 0; i < 4; i++) { now += 60_000; await t.step(); }
  assert.deepEqual([t.state(second).state, t.state(second).dropped], ["running", []]);
  silent = false;
  now += 60_000;
  await t.finishAll([first, second]);
  assert.deepEqual(placed(t, second), placed(t, first));
  t.done();
});
