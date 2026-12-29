/**
 * WHAT `fleet job list` SAYS OF IDLE BOXES (A11-1065): through `remote.ts`'s own `list`, over a real job store and a real lease ledger in temp folders,
 * and through the `fleet` command. No box and no control plane.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { holderOf, ledgerClaims } from "./claims.ts";
import { EXIT, main, realDeps } from "./cli.ts";
import { idleBoxLines, idleFleetOf } from "./idle-boxes.ts";
import type { IdleFleet } from "./idle-boxes.ts";
import { remote, ALL_AT_ONCE_NEEDS_REASON, submitRefusal } from "./remote.ts";
import type { SubmitPayload } from "./remote.ts";
import { harness } from "./runner.fixture.ts";
import type { BoxRequest, JobRequest } from "./types.ts";

const NOW = Date.UTC(2026, 9, 25, 10, 0, 0);
const FLEET = ["w2", "w3", "w4"];
const named = (...names: string[]): BoxRequest => ({ kind: "named", names });
const count = (n: number): BoxRequest => ({ kind: "count", count: n });

type Records = Partial<Pick<IdleFleet, "drifting" | "trials">> & { parked?: string[] };

function rig(records: Records = {}, fleet: string[] = FLEET) {
  const t = harness({ now: () => NOW });
  const claims = ledgerClaims(t.ledger);
  const requestOf = (id: string): JobRequest => (t.store.readRequest(id) as { ok: true; value: JobRequest }).value;
  const queue = (boxes: BoxRequest, over: Partial<JobRequest> = {}): string => {
    const id = t.submit(boxes, over);
    claims.enqueue(requestOf(id));
    return id;
  };
  const hold = (boxes: string[], holder = "fj-holder", kind: "capture" | "maintain" | "read" = "capture") => {
    assert.ok(t.ledger.tryTake({ id: holder, holder: holderOf(holder), kind, label: "another", boxes }).taken);
  };
  const idleFleet = (): IdleFleet => ({
    boxes: fleet.map((name) => ({ name, ...(records.parked?.includes(name) ? { parked: { since: "2026-10-20", reason: "no answer" } } : {}) })),
    drifting: records.drifting ?? {}, trials: records.trials ?? [],
  });
  const list = (...args: string[]) => remote(["list", ...args], { store: t.store, ledger: t.ledger, idleFleet, now: () => NOW });
  const lines = (): string[] => list().stderr.split("\n").filter(Boolean);
  return { ...t, claims, requestOf, queue, hold, list, lines, idleFleet };
}

const HOLDER = "fleet-jobs:fj-holder";

test("a job that needs all its boxes at once is named, with the box it waits for and who holds it", () => {
  const t = rig();
  t.hold(["w4"]);
  const id = t.queue(named("w2", "w3", "w4"), { allAtOnce: true });
  assert.deepEqual(t.lines(), [
    "2 boxes are idle while 1 job waits: w2, w3",
    `${id} (A11-243) needs all 3 of its boxes at once and waits for w4, held by ${HOLDER}`,
  ]);
  t.done();
});

test("a count job that needs all its boxes at once says how many are free, and `ready` that it wants every ready one", () => {
  const t = rig();
  t.hold(["w3", "w4"]);
  const id = t.queue(count(2), { allAtOnce: true });
  assert.deepEqual(t.lines(), [
    "1 box is idle while 1 job waits: w2",
    `${id} (A11-243) needs all 2 boxes at once and 1 is free; waits for w3, held by ${HOLDER}; w4, held by ${HOLDER}`,
  ]);
  t.claims.release(id);
  t.done();
});

const firstInLine = (id: string, boxes: string): string =>
  `${id} (A11-243) is first in line for ${boxes} and has not taken a box yet: the service wakes and checks a box before it takes it`;

test("a `ready` job takes what is ready, and a count with nothing held starts on what it can have: neither is said to wait for all", () => {
  const t = rig({ parked: ["w4"] });
  const short = t.queue(count(3), { allAtOnce: true });
  assert.equal(t.lines()[1], firstInLine(short, "w2, w3"));
  t.claims.release(short);
  t.hold(["w3"]);
  const ready = t.queue({ kind: "ready" });
  assert.equal(t.lines()[1], firstInLine(ready, "w2"));
  t.done();
});

test("a trial job that asks for a count is given only a box the trial records say carries its release", () => {
  const trial = { layer: "nvda-worker", package: "p", version: "1.0.0", code: "new" } as const;
  const record = { box: "w4", owner: "A11-243", release: "p@1.0.0", code: "new", core: "c", startedAt: "2026-10-25T09:00:00Z" };
  const another = { ...record, box: "w2", code: "older" };
  const t = rig({ trials: [record, another] });
  t.hold(["w4"]);
  t.queue(count(1), { trial });
  assert.deepEqual(t.lines(), [
    "1 box is idle and no waiting job can use it: w3 (the waiting jobs could not use it)",
    "w2 is idle and out of capture: on A11-243's trial of p@1.0.0 since 2026-10-25T09:00:00Z",
  ]);
  t.ledger.releaseAll("fj-holder");
  assert.equal(t.lines()[0], "1 box is idle while 1 job waits: w4");
  t.done();
});

test("a box a running job has had, or a queued job named and gave up on, is not said to be one it never asked for", () => {
  const t = rig({}, ["w2", "w3", "w4", "w5"]);
  t.hold(["w4"]);
  const running = t.queue(count(3));
  assert.ok(t.ledger.take(running, ["w2", "w3"]).taken);
  t.store.writeState(running, { version: 1, state: "running", boxes: ["w2", "w3"], readings: {}, dropped: [], captures: [], notes: [], startedAt: null });
  t.ledger.releaseBoxes(running, ["w2"]);
  const entry = () => t.claims.enqueue(t.requestOf(running), { want: { count: 1 }, cannotUse: ["w2", "w5"] });
  entry();
  assert.deepEqual(t.lines(), [
    "1 box is idle and no waiting job can use it: w2 (the waiting jobs have had it)",
    "1 box is idle and no waiting job can use it: w5 (the waiting jobs could not use it)",
  ]);
  t.claims.release(running);
  const queued = t.queue(named("w4", "w5"));
  t.claims.enqueue(t.requestOf(queued), { want: { named: ["w4"] } });
  assert.ok(t.lines().includes("1 box is idle and no waiting job can use it: w5 (the waiting jobs could not use it)"), t.lines().join("\n"));
  t.done();
});

test("a job that can take its idle boxes is first in line for them, and each job held back says which boxes", () => {
  const t = rig();
  const first = t.queue(named("w2"));
  const second = t.queue(named("w3", "w4"), { label: "A11-9" });
  assert.deepEqual(t.lines(), [
    "3 boxes are idle while 2 jobs wait: w2, w3, w4",
    `${first} (A11-243) is first in line for w2 and has not taken a box yet: the service wakes and checks a box before it takes it (this holds back w2)`,
    `${second} (A11-9) is first in line for w3, w4 and has not taken a box yet: the service wakes and checks a box before it takes it (this holds back w3, w4)`,
  ]);
  t.done();
});

test("a running job that still wants boxes counts as waiting, and idle boxes it did not name are said to be of no use to it", () => {
  const t = rig();
  t.hold(["w4"]);
  const id = t.queue(named("w3", "w4"));
  assert.ok(t.ledger.take(id, ["w3"]).taken);
  t.store.writeState(id, { version: 1, state: "running", boxes: ["w3"], readings: {}, dropped: [], captures: [], notes: [], startedAt: null });
  assert.deepEqual(t.lines(), ["1 box is idle and no waiting job can use it: w2 (the waiting jobs name other boxes)"]);
  t.done();
});

test("a count job that looked at an idle box and could not use it says so", () => {
  const t = rig();
  t.hold(["w3", "w4"]);
  const id = t.queue(count(2));
  t.claims.enqueue(t.requestOf(id), { want: { count: 2 }, cannotUse: ["w2"] });
  assert.deepEqual(t.lines(), ["1 box is idle and no waiting job can use it: w2 (the waiting jobs could not use it)"]);
  t.queue(named("w3"));
  assert.deepEqual(t.lines(), ["1 box is idle and no waiting job can use it: w2 (the waiting jobs name other boxes, or could not use it)"]);
  t.done();
});

test("an idle box that is parked, off the manifest or on a trial is out of capture, with the reason", () => {
  const trial = { box: "w4", owner: "A11-1", release: "nvda-worker@1.0.0", code: "c", core: "c", startedAt: "2026-10-25T09:00:00Z" };
  const t = rig({ parked: ["w2"], drifting: { w3: "off the manifest: Edge is 1, the manifest wants 2" }, trials: [trial] }, ["w2", "w3", "w4", "w5"]);
  t.hold(["w5"]);
  t.queue(count(1));
  assert.deepEqual(t.lines(), [
    "w2 is idle and out of capture: parked since 2026-10-20: no answer",
    "w3 is idle and out of capture: off the manifest: Edge is 1, the manifest wants 2",
    "w4 is idle and out of capture: on A11-1's trial of nvda-worker@1.0.0 since 2026-10-25T09:00:00Z",
  ]);
  t.done();
});

test("a trial job and a facts job may use a box that is off the manifest, and neither is given a parked one", () => {
  const t = rig({ parked: ["w2"], drifting: { w3: "off the manifest: Worker code" } }, ["w2", "w3"]);
  const id = t.queue(named("w2", "w3"), { allAtOnce: true, trial: { layer: "nvda-worker", package: "p", version: "1.0.0", code: "c" } });
  assert.deepEqual(t.lines(), [
    "1 box is idle while 1 job waits: w3",
    `${id} (A11-243) is first in line for w3 and has not taken a box yet: the service wakes and checks a box before it takes it`,
    "w2 is idle and out of capture: parked since 2026-10-20: no answer",
  ]);
  t.claims.release(id);
  t.queue(named("w3"), { kind: "facts" });
  assert.equal(t.lines()[0], "1 box is idle while 1 job waits: w3");
  t.done();
});

test("a scheduled maintain ahead of the jobs is named, and a box under a `read` lease is still idle", () => {
  const t = rig({}, ["w2", "w3"]);
  t.hold(["w3"], "fj-reader", "read");
  t.ledger.enqueue({ id: "freeze", holder: "fleet-freeze:run", kind: "maintain", label: "freeze", want: { named: ["w2"] }, enqueuedAt: 1 });
  t.queue(named("w2"));
  assert.deepEqual(t.lines(), [
    "1 box is idle while 1 job waits: w2",
    "fleet-freeze:run is ahead of the jobs for w2",
    "1 box is idle and no waiting job can use it: w3 (the waiting jobs name other boxes)",
  ]);
  t.done();
});

test("with no idle box, or no job waiting, `list` adds nothing: a cancelled or ended job does not wait, and the fleet is then not read", () => {
  const t = rig();
  assert.equal(t.list().stderr, "");
  t.hold(FLEET);
  const id = t.queue(named("w2"));
  assert.equal(t.list().stderr, "", "every box is held");
  t.ledger.releaseAll("fj-holder");
  t.store.markCancelled(id, new Date(NOW).toISOString());
  const unread = () => assert.fail("the fleet was read with no job waiting");
  assert.equal(remote(["list"], { store: t.store, ledger: t.ledger, idleFleet: unread, now: () => NOW }).stderr, "");
  t.done();
});

test("`--json` on stdout is the same list, whatever is said of idle boxes, and whatever `--label` chose", () => {
  const t = rig();
  t.queue(named("w2"));
  const without = remote(["list"], { store: t.store, ledger: t.ledger, now: () => NOW });
  const with_ = t.list();
  assert.equal(with_.stdout, without.stdout);
  assert.equal(without.stderr, "");
  assert.notEqual(with_.stderr, "");
  assert.equal(t.list("--label", "nobody").stderr, with_.stderr);
  t.done();
});

test("a ledger or an inventory that cannot be read is said in one line, and the jobs are still listed", () => {
  const t = rig();
  t.queue(named("w2"));
  const noFleet = remote(["list"], { store: t.store, ledger: t.ledger, idleFleet: () => { throw new Error("the control plane could not be reached"); }, now: () => NOW });
  assert.equal(noFleet.stderr, "whether boxes are idle while jobs wait cannot be told: the control plane could not be reached\n");
  assert.equal((JSON.parse(noFleet.stdout) as unknown[]).length, 1);
  writeFileSync(t.ledger.path, "not json");
  const noLedger = t.list();
  assert.equal(noLedger.code, 0);
  assert.match(noLedger.stderr, /^whether boxes are idle while jobs wait cannot be told: .*JSON.*\n$/);
  assert.equal((JSON.parse(noLedger.stdout) as unknown[]).length, 1);
  t.done();
});

test("`fleet job list` prints what the control plane says of idle boxes on stderr, and only the jobs on stdout", async () => {
  let out = "";
  let err = "";
  const transport = () => ({ file: "sh", args: ["-c", "echo '[]'; echo '1 box is idle' >&2"] });
  const code = await main(["job", "list", "--json"], { ...realDeps(), transport, out: (text) => { out += text; }, err: (text) => { err += text; } });
  assert.deepEqual([code, out, err], [EXIT.OK, "[]\n", "1 box is idle\n"]);
});

test("a submit's `allAtOnce` is true or absent, and not beside `ready`", () => {
  const payload: SubmitPayload = { label: "A11-1", pages: ["https://x.test/a"], boxes: count(2), passes: 1, body: {}, freeze: null, submittedBy: "t@h" };
  const refusal = (over: Partial<Record<keyof SubmitPayload, unknown>>) => submitRefusal({ ...payload, ...over } as SubmitPayload, { now: NOW, known: null });
  assert.equal(refusal({}), null);
  assert.equal(refusal({ allAtOnce: true, allAtOnceReason: "one reading of every box" }), null);
  assert.equal(refusal({ allAtOnce: false }), "allAtOnce is true or absent");
  assert.match(refusal({ allAtOnce: true, allAtOnceReason: "why", boxes: { kind: "ready" } })!, /^--all-at-once is for a number of boxes/);
});

test("the control plane refuses `allAtOnce` with no reason, as an older `fleet` sends it, and names --same-box-as", () => {
  const payload: SubmitPayload = { label: "A11-1", pages: ["https://x.test/a"], boxes: count(2), passes: 1, body: {}, freeze: null, submittedBy: "t@h", allAtOnce: true };
  for (const allAtOnceReason of [undefined, "", "   ", "--boxes", "https://x.test/a"]) {
    assert.equal(submitRefusal({ ...payload, allAtOnceReason }, { now: NOW, known: null }), ALL_AT_ONCE_NEEDS_REASON, String(allAtOnceReason));
  }
  assert.match(ALL_AT_ONCE_NEEDS_REASON, /use --same-box-as <job>, which holds no box idle\.$/);
});

test("a count job that needs all its boxes counts only those it could be given, and is not short when enough are free", () => {
  const t = rig({ parked: ["w3"] }, ["w2", "w3", "w4", "w5"]);
  t.hold(["w4", "w5"]);
  const id = t.queue(count(2), { allAtOnce: true });
  assert.match(t.lines()[1]!, /needs all 2 boxes at once and 1 is free;/);
  t.claims.release(id);
  const three = rig();
  three.hold(["w4"]);
  const exact = three.queue(count(2), { allAtOnce: true });
  assert.equal(three.lines()[1], firstInLine(exact, "w2, w3"));
  three.claims.release(exact);
  const short = three.queue(count(3), { allAtOnce: true });
  assert.equal(three.lines()[1], `${short} (A11-243) needs all 3 boxes at once and 2 are free; waits for w4, held by ${HOLDER}`);
  t.done();
  three.done();
});

test("a box a job ahead has reserved is not counted as free for a count behind it", () => {
  const t = rig();
  t.hold(["w4"]);
  const older = t.queue(named("w2", "w4"), { allAtOnce: true });
  const younger = t.queue(count(2), { allAtOnce: true });
  const text = t.lines().join("\n");
  assert.ok(text.includes(`${younger} (A11-243) needs all 2 boxes at once and 1 is free;`), text);
  assert.ok(text.includes(`${older} (A11-243) needs all 2 of its boxes`), text);
  t.done();
});

test("a job that takes some of its boxes is not said to need all of them", () => {
  const t = rig();
  t.hold(["w4"]);
  const id = t.queue(named("w3", "w4"));
  assert.equal(t.lines()[1], firstInLine(id, "w3"));
  t.done();
});

test("a trial job behind a job that has not said what it cannot use is said to wait for it", () => {
  const t = rig({ drifting: { w3: "off the manifest: Worker code" } });
  const head = t.queue(count(2), { allAtOnce: true });
  const trial = t.queue(named("w3"), { trial: { layer: "nvda-worker", package: "p", version: "1.0.0", code: "c" } });
  assert.ok(t.lines().includes(`${trial} (A11-243) waits: w3 is held by fleet-jobs:${head} (this holds back w3)`), t.lines().join("\n"));
  t.done();
});

test("a job that needs all its boxes at once does not say it waits for a held box it cannot use (A11-1114)", () => {
  const t = rig({ drifting: { w4: "off the manifest: Worker code" } });
  t.hold(["w3", "w4"]);
  const id = t.queue(count(2), { allAtOnce: true });
  t.claims.enqueue(t.requestOf(id), { want: { count: 2 }, cannotUse: ["w4"] });
  assert.equal(t.lines()[1], `${id} (A11-243) needs all 2 boxes at once and 1 is free; waits for w3, held by ${HOLDER}`);
  t.done();
});

test("boxes are listed by their number, not letter by letter", () => {
  const t = rig({}, ["w10", "w2"]);
  t.queue(named("w10", "w2"));
  assert.equal(t.lines()[0], "2 boxes are idle while 1 job waits: w2, w10");
  t.done();
});

test("an entry a cancelled or ended job has left behind is not first in line", () => {
  const t = rig();
  const cancelled = t.queue(named("w2"));
  const ended = t.queue(named("w2"));
  const live = t.queue(named("w2"));
  t.store.markCancelled(cancelled, new Date(NOW).toISOString());
  t.store.writeState(ended, { version: 1, state: "failed", boxes: [], readings: {}, dropped: [], captures: [], notes: [], startedAt: null });
  assert.deepEqual(t.lines().slice(0, 2), ["1 box is idle while 1 job waits: w2", firstInLine(live, "w2")]);
  t.done();
});

test("a box a running job dropped is not one it has had", () => {
  const t = rig();
  t.hold(["w4"]);
  const id = t.queue(count(3));
  t.store.writeState(id, { version: 1, state: "running", boxes: ["w2", "w3"], readings: {}, dropped: [{ box: "w3", reason: "gone" }], captures: [], notes: [], startedAt: null });
  t.claims.enqueue(t.requestOf(id), { want: { count: 1 }, cannotUse: ["w2", "w3"] });
  assert.deepEqual(t.lines(), [
    "1 box is idle and no waiting job can use it: w2 (the waiting jobs have had it)",
    "1 box is idle and no waiting job can use it: w3 (the waiting jobs could not use it)",
  ]);
  t.done();
});

test("with no job waiting the pure function says nothing, and unreadable trial records are not read as none", () => {
  const t = rig();
  assert.deepEqual(idleBoxLines({ ...t.idleFleet(), ledger: { version: 1, leases: [], queue: [] }, requests: new Map(), had: new Map() }), []);
  t.queue(named("w2"));
  assert.equal(remote(["list"], { store: t.store, idleFleet: t.idleFleet, now: () => NOW }).stderr, "", "without a ledger nothing is said");
  assert.throws(() => idleFleetOf([], {}, { unreadable: "trials.json is not JSON" }), /trials.json is not JSON/);
  const record = { box: "w2", owner: "o", release: "r", code: "c", core: "c", startedAt: "2026-10-25T09:00:00Z" };
  assert.deepEqual(idleFleetOf([{ name: "w2" }], { w2: "x" }, { records: [record] }), { boxes: [{ name: "w2" }], drifting: { w2: "x" }, trials: [record] });
  t.done();
});

test("boxes passed over for the same reason share one line, in number order", () => {
  const t = rig({}, ["w10", "w4", "w3", "w2"]);
  t.queue(named("w4"), { allAtOnce: true });
  t.hold(["w4"]);
  assert.deepEqual(t.lines(), ["3 boxes are idle and no waiting job can use them: w2, w3, w10 (the waiting jobs name other boxes)"]);
  t.done();
});

test("an idle box a --same-box-as job has had and let go is said to be one it does not name, since it takes a box again when it has work there", () => {
  const t = rig({}, ["w2", "w3"]);
  t.hold(["w3"]);
  const follower = t.queue(named("w2", "w3"), { sameBoxAs: "fj-20261229T100000Z-000001" });
  assert.ok(t.ledger.take(follower, ["w2"]).taken);
  t.store.writeState(follower, { version: 1, state: "running", boxes: ["w2"], readings: {}, dropped: [], captures: [], notes: [], startedAt: null });
  t.ledger.releaseBoxes(follower, ["w2"]);
  t.claims.enqueue(t.requestOf(follower), { want: { named: ["w3"] } });
  assert.deepEqual(t.lines(), ["1 box is idle and no waiting job can use it: w2 (the waiting jobs name other boxes)"]);
  t.done();
});
