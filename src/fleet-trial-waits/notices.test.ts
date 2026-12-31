/**
 * WHO IS TOLD THAT A QUEUED JOB COULD USE ITS IDLE TRIAL BOXES (A11-1159), through the `fleet trial` commands of `remote.ts` over a stand-in fleet
 * (`waits.fixture.ts`).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ledgerClaims } from "../fleet-jobs/claims.ts";
import type { BoxRequest, JobRequest } from "../fleet-jobs/types.ts";
import { putBackCommands } from "../fleet-trials.ts";
import { trialFigures } from "./commands.ts";
import type { NoticeOut, NoticesAnswer, TrialDeps } from "./commands.ts";
import { HOLDER, MIN, T0, at, named, rig, trialOn } from "./waits.fixture.ts";

type Rig = ReturnType<typeof rig>;
const OTHER = "A11-1158";

/** A job that waits in the service's queue, as the runner leaves one that got no box. */
function queued(t: Rig, want: BoxRequest = { kind: "count", count: 1 }, over: Partial<JobRequest> = {}): string {
  const id = t.job(want, { label: OTHER, ...over });
  const request = t.store.readRequest(id) as { ok: true; value: JobRequest };
  ledgerClaims(t.ledger, { graceMs: 24 * 60 * MIN }).enqueue(request.value);
  return id;
}

/** The last capture on each box ended `minutes` ago. */
function idleFor(t: Rig, minutes: number, ...boxes: string[]): void {
  const id = t.job(named(...boxes), { label: HOLDER, submittedAt: at(t.now() - 60 * MIN) });
  t.state(id, boxes.map((box) => ({ box, finishedAt: at(t.now() - minutes * MIN) })), { state: "done" });
}

const notices = (t: Rig): NoticeOut[] => t.answer<NoticesAnswer>("trial-wait", "--notices").asks;
const told = (t: Rig): void => { for (const notice of notices(t)) t.told(notice); };
const boxesOf = (list: NoticeOut[]): string[][] => list.map((notice) => notice.boxes.map(({ box }) => box));
const one = () => rig({ boxes: ["w2"] });

test("the incident: two boxes idle on one trial while its holder runs on a third: one notice with both boxes, the job and the command, told once", () => {
  const t = rig({ boxes: ["w10", "w14", "w15"] });
  const running = t.job(named("w15"));
  t.state(running, [{ box: "w15", status: "dispatched" }], { boxes: ["w15"] });
  idleFor(t, 19, "w10", "w14");
  const job = queued(t, { kind: "count", count: 2 });
  const [notice, ...more] = notices(t);
  assert.deepEqual(more, []);
  assert.match(notice!.id, /^tn-[0-9a-f]{8}$/);
  assert.equal(notice!.holder, HOLDER);
  assert.equal(notice!.text, `Idle on your trial (${HOLDER}): w10 (19 min), w14 (19 min). Job ${job} (${OTHER}) is queued and has no box it can use. `
    + "If you are done with these boxes, put them back, in a checkout of control: pnpm run fleet:deploy -- --limit=w10,w14 --allow-protocol-change. "
    + "A box that is asleep is woken first: pnpm run fleet:wake -- w10 w14. "
    + `Nothing is put back unless you do it. If you still need one: fleet trial keep <box> --label ${HOLDER} --for 1h --reason "<why>"`);
  t.tick(MIN);
  assert.deepEqual(notices(t).map(({ id }) => id), [notice!.id], "not told yet, so it is handed out again");
  const { toldAt } = t.told(notice!);
  t.tick(MIN);
  assert.equal(t.told(notice!).toldAt, toldAt, "a second call changes nothing");
  assert.deepEqual(notices(t), []);
  assert.equal(t.record().notices!.length, 1);
  t.done();
});

test("ten minutes idle is not enough; a second more is", () => {
  const t = one();
  idleFor(t, 10, "w2");
  queued(t);
  assert.deepEqual(notices(t), []);
  assert.deepEqual(t.idle().starved![0]!.boxes.map(({ box }) => box), ["w2"], "a status names it from the first minute");
  t.tick(1000);
  assert.deepEqual(boxesOf(notices(t)), [["w2"]]);
  t.done();
});

test("`trial wait` hands the untold notices out beside its asks, and `told` takes their IDs", () => {
  const t = one();
  queued(t);
  const [notice] = t.wait("A11-9", "--stop").asks as unknown as NoticeOut[];
  assert.match(notice!.id, /^tn-/);
  assert.match(t.told(notice!).toldAt, /^2026-/);
  assert.deepEqual(t.wait("A11-9", "--stop").asks, []);
  assert.match(t.run("trial-told", "tn-00000000").stderr, /no open notice "tn-00000000"/);
  t.done();
});

test("`--notices` registers no wait and takes no other option", () => {
  const t = one();
  notices(t);
  assert.deepEqual(t.record().waits, []);
  const result = t.run("trial-wait", "--notices", "--label", OTHER);
  assert.deepEqual([result.code, result.stderr], [2, "fleet trial wait --notices takes no other option\n"]);
  t.done();
});

const silent: [string, (t: Rig) => void][] = [
  ["a box is free for the job", () => {}],
  ["the holder's own job", (t) => { t.setTrials([trialOn("w2", OTHER)]); }],
  ["a job of the holder waits for the box", (t) => { t.job(named("w2")); }],
  ["a kept box", (t) => { t.answer("trial-keep", "w2", "--label", HOLDER, "--for", "1h", "--reason", "r"); }],
  ["a parked box", (t) => { t.fleet.parked.push("w2"); }],
  ["an unreachable box", (t) => { t.fleet.unreachable.push("w2"); }],
  ["a box with an open ask", (t) => { t.wait("A11-9"); }],
];

for (const [what, arrange] of silent) {
  test(`no notice: ${what}`, () => {
    const free = what === "a box is free for the job";
    const t = rig({ boxes: free ? ["w2", "w3"] : ["w2"], onTrial: ["w2"] });
    arrange(t);
    queued(t);
    assert.deepEqual(notices(t), []);
    t.done();
  });
}

test("no notice for a facts job, a trial job, a job that names boxes, a cancelled one, one out of the queue or one that is running", () => {
  const trial = { layer: "nvda-worker", package: "p", version: "2.0.0", code: "other" } as const;
  const jobs: [string, (t: Rig) => unknown][] = [
    ["facts", (t) => queued(t, { kind: "count", count: 1 }, { kind: "facts" })],
    ["trial", (t) => queued(t, { kind: "count", count: 1 }, { trial })],
    ["named", (t) => queued(t, named("w3"))],
    ["cancelled", (t) => t.store.markCancelled(queued(t), at(T0))],
    ["out of the queue", (t) => t.job({ kind: "count", count: 1 }, { label: OTHER })],
    ["running", (t) => t.state(queued(t), [], {})],
  ];
  for (const [what, submit] of jobs) {
    const t = rig({ boxes: ["w2", "w3"], onTrial: ["w2"] });
    assert.ok(t.ledger.tryTake({ id: "m", holder: "fleet-freeze:1", kind: "maintain", label: "x", boxes: ["w3"] }).taken);
    submit(t);
    assert.deepEqual(notices(t), [], what);
    t.done();
  }
});

test("a `ready` job is starved too, and a box that differs from the manifest only by its trial is one it could have", () => {
  const t = one();
  t.fleet.drifting.w2 = "worker code differs";
  queued(t, { kind: "ready" });
  assert.deepEqual(boxesOf(notices(t)), [["w2"]]);
  t.done();
});

test("a `--same-box-as` job could have only the boxes the other job captured on", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  const source = t.job({ kind: "count", count: 1 }, { label: OTHER });
  t.state(source, [{ box: "w3" }], { state: "done" });
  queued(t, { kind: "count", count: 1 }, { sameBoxAs: source });
  assert.deepEqual(boxesOf(notices(t)), [["w3"]]);
  t.done();
});

test("`--all-at-once` for two with one free box is starved; the same job without it is not", () => {
  for (const [over, expected] of [[{ allAtOnce: true }, [["w2"]]], [{}, []]] as const) {
    const t = rig({ boxes: ["w2", "w3"], onTrial: ["w2"] });
    queued(t, { kind: "count", count: 2 }, over);
    assert.deepEqual(boxesOf(notices(t)), expected);
    t.done();
  }
});

test("a job that does not start on any box is starved until its whole count is free: each-box, idle-before, cases; a `ready` one needs one", () => {
  const whole: Partial<JobRequest>[] = [{ eachBox: true }, { idleBefore: 5 }, { cases: [{ id: "c", url: "u", body: {} }] }, { everyBox: true }];
  for (const over of whole) {
    const t = rig({ boxes: ["w2", "w3"], onTrial: ["w2"] });
    queued(t, { kind: "count", count: 2 }, over);
    assert.deepEqual(boxesOf(notices(t)), [["w2"]], JSON.stringify(over));
    t.done();
  }
  const t = rig({ boxes: ["w2", "w3"], onTrial: ["w2"] });
  queued(t, { kind: "ready" });
  assert.deepEqual(notices(t), []);
  t.done();
});

test("a box whose trial is being ended is not one a job could have", () => {
  const t = one();
  queued(t);
  const [ask] = t.wait("A11-9").asks as unknown as NoticeOut[];
  t.told(ask!);
  t.waits.change((record) => ({ record: { ...record, asks: record.asks.map((entry) => ({ ...entry, endingSince: t.now() })) }, answer: null }));
  assert.deepEqual(t.idle().starved, []);
  t.done();
});

test("two holders get a notice each; two jobs are named in one", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  t.setTrials([trialOn("w2"), trialOn("w3", "A11-7")]);
  const first = queued(t);
  const second = queued(t, { kind: "count", count: 1 }, { label: "A11-8" });
  const out = notices(t);
  assert.deepEqual(out.map(({ holder, jobs }) => [holder, jobs.map(({ id }) => id)]), [[HOLDER, [first, second]], ["A11-7", [first, second]]]);
  assert.match(out[0]!.text, new RegExp(`Jobs ${first} \\(${OTHER}\\), ${second} \\(A11-8\\) are queued and have no box they can use\\. If you are done with this box, put it back`));
  t.done();
});

test("an untold notice follows the boxes, and closes when none is left", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  queued(t);
  const [first] = notices(t);
  t.job(named("w3"));
  assert.deepEqual(boxesOf(notices(t)), [["w2"]]);
  assert.equal(notices(t)[0]!.id, first!.id);
  t.job(named("w2"));
  assert.deepEqual(notices(t), []);
  assert.deepEqual(t.record().notices, []);
  assert.deepEqual(t.record().noticeHistory!.map(({ id, outcome }) => [id, outcome]), [[first!.id, "nothing was left to tell of"]]);
  t.done();
});

test("told, used, idle again: a new notice. Told, then a second job in the same idle spell: none", () => {
  const t = one();
  queued(t);
  const [first] = notices(t);
  t.told(first!);
  queued(t, { kind: "count", count: 1 }, { label: "A11-8" });
  assert.deepEqual(notices(t), []);
  t.tick(MIN);
  idleFor(t, 0, "w2");
  assert.deepEqual(notices(t), [], "used a moment ago");
  assert.equal(t.record().noticeHistory![0]!.outcome, "the idle spells of its boxes ended");
  t.tick(11 * MIN);
  const [again] = notices(t);
  assert.notEqual(again!.id, first!.id);
  assert.deepEqual(boxesOf([again!]), [["w2"]]);
  t.told(again!);
  t.tick(MIN);
  idleFor(t, 0, "w2");
  notices(t);
  assert.deepEqual(t.record().noticeHistory!.map(({ id }) => id), [first!.id, again!.id], "the history keeps each closed one");
  t.done();
});

test("a box that goes idle after its holder was told gets a notice of its own", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  const running = t.job(named("w3"));
  t.state(running, [{ box: "w3", status: "dispatched" }], { boxes: ["w3"] });
  queued(t);
  told(t);
  t.tick(MIN);
  t.state(running, [{ box: "w3", finishedAt: at(t.now()) }], { state: "done" });
  t.tick(11 * MIN);
  assert.deepEqual(boxesOf(notices(t)), [["w3"]]);
  assert.equal(t.record().notices!.length, 2);
  t.done();
});

test("a keep ends the idle spell, and its end starts another", () => {
  const t = one();
  queued(t);
  told(t);
  t.answer("trial-keep", "w2", "--label", HOLDER, "--for", "30m", "--reason", "r");
  assert.deepEqual(notices(t), []);
  t.tick(31 * MIN);
  assert.deepEqual(boxesOf(notices(t)), [["w2"]]);
  t.done();
});

test("a new trial on the box ends the spell of the old one", () => {
  const t = one();
  queued(t);
  told(t);
  t.setTrials([trialOn("w2", HOLDER, at(t.now()))]);
  t.tick(11 * MIN);
  assert.deepEqual(boxesOf(notices(t)), [["w2"]]);
  assert.equal(t.record().noticeHistory!.length, 1);
  t.done();
});

test("nothing is ended: hours after a notice was told, the minute pass ends no trial and takes no lease", () => {
  const t = one();
  queued(t);
  told(t);
  t.tick(5 * 60 * MIN);
  assert.deepEqual(t.answer("trial-end-next"), { end: null, unread: null });
  const live = t.ledger.live();
  assert.ok(live.ok);
  assert.deepEqual(live.ledger.leases, []);
  assert.equal(t.endable(), null);
  t.done();
});

test("the minute pass alone opens the notice", () => {
  const t = one();
  queued(t);
  t.answer("trial-end-next");
  assert.equal(t.record().notices!.length, 1);
  t.done();
});

test("a waits file from before notices is read; a list that is not one is not", () => {
  const t = one();
  writeFileSync(t.waits.path, JSON.stringify({ version: 1, waits: [], asks: [], keeps: [], lastBusy: {}, history: [] }));
  queued(t);
  assert.equal(notices(t).length, 1);
  for (const list of ["notices", "noticeHistory"]) {
    writeFileSync(t.waits.path, JSON.stringify({ version: 1, waits: [], asks: [], keeps: [], lastBusy: {}, history: [], [list]: {} }));
    assert.match(t.run("trial-wait", "--notices").stderr, /not a version 1 record/);
  }
  t.done();
});

test("when a record cannot be read, no notice is opened, changed or handed out, and the reason is given", () => {
  const broken: [(t: Rig) => void, RegExp][] = [
    [(t) => writeFileSync(t.trialsPath, "{"), /trials\.json is not JSON/],
    [(t) => writeFileSync(t.ledger.path, "{"), /lease ledger is unreadable/],
    [(t) => writeFileSync(join(t.store.jobDir(t.job(named("w2"))), "request.json"), "{"), /request\.json is unreadable/],
    [(t) => { t.fleet.broken = "the inventory could not be read"; }, /inventory could not be read/],
  ];
  for (const [breakIt, words] of broken) {
    const t = one();
    queued(t);
    notices(t);
    const before = readFileSync(t.waits.path, "utf8");
    breakIt(t);
    const answer = t.answer<NoticesAnswer>("trial-wait", "--notices");
    assert.deepEqual(answer.asks, []);
    assert.match(answer.unread!, words);
    assert.equal(readFileSync(t.waits.path, "utf8"), before);
    t.done();
  }
});

test("a box that also carries our NVDA is put back by its own command, each command with its own boxes; the text is one line", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  t.setTrials([trialOn("w2"), { ...trialOn("w3"), ownNvda: "2026.3.2" }]);
  queued(t);
  const [notice] = notices(t);
  assert.match(notice!.text, /put them back, in a checkout of control: pnpm run fleet:deploy -- --limit=w2 --allow-protocol-change and pnpm run fleet:own-nvda -- --put-back --owner=A11-1050 --limit=w3 --allow-protocol-change\. /);
  assert.match(notice!.text, /pnpm run fleet:wake -- w2 w3\. /);
  assert.doesNotMatch(notice!.text, /\n/);
  assert.deepEqual(putBackCommands(HOLDER, [{ box: "w3", ownNvda: "x" }]), ["pnpm run fleet:own-nvda -- --put-back --owner=A11-1050 --limit=w3 --allow-protocol-change"]);
  t.done();
});

test("`trial idle` gives the starved jobs, each idle box's waiting jobs and how its notice stands, the history, and writes nothing", () => {
  const t = one();
  const job = queued(t);
  assert.equal(t.idle().boxes![0]!.notice, undefined, "nothing is on record yet");
  assert.throws(() => readFileSync(t.waits.path), /ENOENT/);
  const [notice] = notices(t);
  const before = t.idle();
  assert.deepEqual(before.starved, [{ id: job, label: OTHER, boxes: [{ box: "w2", holder: HOLDER, idleSince: at(T0 - 60 * MIN) }] }]);
  assert.deepEqual([before.boxes![0]!.waitingJobs, before.boxes![0]!.notice], [[{ id: job, label: OTHER }], "not told yet"]);
  assert.equal(before.notices[0]!.id, notice!.id);
  t.told(notice!);
  assert.equal(t.idle().boxes![0]!.notice, `told ${at(T0)}`);
  t.job(named("w2"));
  t.answer("trial-end-next");
  assert.deepEqual(t.idle().noticeHistory.map(({ id, closedAt, toldAt }) => [id, closedAt, toldAt]), [[notice!.id, at(T0), at(T0)]]);
  t.done();
});

test("the figure adds up the idle minutes of the boxes a starved job could have; 0 with none, none when the records cannot be read", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  const figure = () => trialFigures(t.deps as TrialDeps)?.idleMinutesWhileJobWaits;
  assert.equal(figure(), 0);
  queued(t);
  queued(t, { kind: "count", count: 1 }, { label: "A11-8" });
  assert.equal(figure(), 120, "each box once, however many jobs could use it");
  writeFileSync(t.trialsPath, "{");
  assert.equal(figure(), undefined);
  t.done();
});
