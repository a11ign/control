/** ENDING AN IDLE TRIAL (A11-1092, step 2): the box is booked, read again, put back, and the answer recorded. Over the stand-in fleet; no box. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { END_DEPLOY_MS, END_LEASE_MS, trialFigures } from "./commands.ts";
import type { EndNextAnswer, TrialDeps } from "./commands.ts";
import { DEPLOY_LIMIT_MS } from "./end-idle.ts";
import { idleWords } from "../fleet-trials.ts";
import { HOLDER, MIN, named, rig, trialOn } from "./waits.fixture.ts";
import type { Want } from "../fleet-leases/types.ts";
import { NO_WORKER_TRIAL, type TrialRecord } from "../fleet-trials.ts";

type Rig = ReturnType<typeof rig>;

const next = (t: Rig): EndNextAnswer => t.answer<EndNextAnswer>("trial-end-next");
const done = (t: Rig, ...args: string[]) => t.answer("trial-end-done", ...args);
const maintained = (t: Rig): string[] => {
  const live = t.ledger.live();
  assert.ok(live.ok);
  return live.ledger.leases.filter((lease) => lease.kind === "maintain").flatMap((lease) => lease.boxes);
};

/** `boxes` idle on one trial, one waiter, and every question it led to told and 11 minutes old. */
function overdue(boxes = ["w2"], count = 1) {
  const t = rig({ boxes });
  const want = ["--boxes", `${count}`];
  const { asks } = t.wait("A11-1046", ...want);
  for (const ask of asks) t.told(ask);
  t.waitThrough(11 * MIN, "A11-1046", ...want);
  return { t, refresh: () => t.wait("A11-1046", ...want) };
}

test("nothing is booked before the holder was told and had 10 minutes", () => {
  const t = rig({ boxes: ["w2"] });
  const [ask] = t.wait("A11-1046").asks;
  t.waitThrough(60 * MIN, "A11-1046");
  assert.deepEqual(next(t).end, null);
  t.told(ask!);
  t.waitThrough(9 * MIN, "A11-1046");
  assert.deepEqual(next(t).end, null);
  assert.deepEqual(maintained(t), []);
  t.done();
});

test("an overdue box is booked with a maintain lease that outlasts the deploy, and reads as being ended while it is", () => {
  const { t, refresh } = overdue();
  const { end } = next(t);
  assert.deepEqual([end?.box, end?.holder], ["w2", HOLDER]);
  const live = t.ledger.live();
  assert.ok(live.ok);
  assert.deepEqual(live.ledger.leases.map((l) => [l.kind, l.boxes, l.expiresAt - l.takenAt]), [["maintain", ["w2"], END_LEASE_MS]]);
  t.tick(MIN);
  refresh();
  assert.equal(t.idle().boxes![0]!.ask, "ending", "its own lease does not make the box used and close the question");
  assert.deepEqual(next(t).end, null, "a second firing starts nothing");
  t.done();
});

test("a job submitted between the decision and the lease keeps the box", () => {
  const trial = { layer: "nvda-worker" as const, package: "p", version: "1.0.0", code: "new" };
  for (const [want, over] of [[named("w2"), {}], [{ kind: "count", count: 1 }, { trial }]] as const) {
    const { t } = overdue();
    const take = t.ledger.tryTake.bind(t.ledger);
    t.ledger.tryTake = (spec) => { t.job(want, over); return take(spec); };
    assert.deepEqual(next(t).end, null);
    assert.deepEqual(maintained(t), []);
    assert.deepEqual(t.asked(), []);
    t.done();
  }
});

test("a job in the queue that names the box, not yet written, keeps it for this pass", () => {
  const { t } = overdue();
  t.ledger.enqueue({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "A11-7", want: { named: ["w2"] }, enqueuedAt: t.now() });
  assert.deepEqual(next(t).end, null);
  assert.deepEqual(maintained(t), []);
  assert.equal(t.asked().length, 1);
  assert.equal(t.idle().boxes![0]!.askReason, "a job in the queue names the box");
  t.done();
});

test("a box that cannot be booked goes behind the other overdue boxes", () => {
  const { t, refresh } = overdue(["w2", "w3"], 2);
  t.ledger.enqueue({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "A11-7", want: { named: ["w2"] }, enqueuedAt: t.now() });
  assert.deepEqual(next(t).end, null);
  refresh();
  assert.equal(next(t).end!.box, "w3");
  t.done();
});

test("a box a capture took after the decision is not put back", () => {
  const { t } = overdue();
  const take = t.ledger.tryTake.bind(t.ledger);
  t.ledger.tryTake = (spec) => { take({ ...spec, id: "c", holder: "c", kind: "capture" }); return take(spec); };
  assert.deepEqual(next(t).end, null);
  assert.deepEqual(maintained(t), []);
  assert.match(t.idle().history.length === 0 ? t.record().asks[0]!.notStarted!.reason : "", /w2 is held by c/);
  t.done();
});

test("a second reading that fails lets the box go", () => {
  const { t } = overdue();
  const take = t.ledger.tryTake.bind(t.ledger);
  t.ledger.tryTake = (spec) => { const took = take(spec); t.fleet.broken = "gone"; return took; };
  assert.deepEqual(next(t).end, null);
  assert.deepEqual(maintained(t), []);
  t.done();
});

test("an unreadable fleet books nothing and writes nothing", () => {
  const { t } = overdue();
  const before = readFileSync(t.waits.path, "utf8");
  writeFileSync(t.trialsPath, "{");
  const answer = next(t);
  assert.equal(answer.end, null);
  assert.match(answer.unread!, /not JSON/);
  assert.equal(readFileSync(t.waits.path, "utf8"), before);
  t.done();
});

test("two waiters and two overdue boxes: the second is booked only after the first is reported", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  for (const ticket of ["A11-1046", "A11-1047"]) for (const ask of t.wait(ticket).asks) if (ask.toldAt === null) t.told(ask);
  const refresh = () => { t.wait("A11-1046"); t.wait("A11-1047"); };
  for (let i = 0; i < 3; i += 1) { t.tick(4 * MIN); refresh(); }
  const first = next(t).end!;
  assert.deepEqual(next(t).end, null);
  t.setTrials([trialOn(first.box === "w2" ? "w3" : "w2")]);
  done(t, first.box, "ok");
  assert.deepEqual(maintained(t), []);
  assert.equal(t.idle().history.at(-1)!.outcome, "its trial there was ended and the box put back");
  refresh();
  assert.equal(next(t).end!.box, first.box === "w2" ? "w3" : "w2");
  t.done();
});

test("a wait refreshed after the record was cleared closes the question, and the report still lets the box go", () => {
  const { t, refresh } = overdue();
  next(t);
  t.setTrials([]);
  refresh();
  assert.deepEqual(t.asked(), []);
  done(t, "w2", "ok");
  assert.deepEqual(maintained(t), []);
  t.done();
});

test("a deploy that ended well over a record that is still there, and one that failed, are not tried again", () => {
  for (const [args, reason] of [[["ok"], /record is still there/], [["failed", "the read-back failed"], /the read-back failed/]] as const) {
    const { t, refresh } = overdue();
    next(t);
    done(t, "w2", ...args);
    assert.deepEqual(maintained(t), []);
    refresh();
    assert.deepEqual(next(t).end, null);
    const box = t.idle().boxes![0]!;
    assert.equal(box.ask, "could not be ended");
    assert.match(box.askReason!, reason);
    t.done();
  }
});

test("a put-back refused before its play is tried again, shows why, and lets another overdue box go first", () => {
  const { t, refresh } = overdue(["w2", "w3"], 2);
  const first = next(t).end!.box;
  done(t, first, "not-started", "a play is running");
  assert.deepEqual(maintained(t), []);
  const box = t.idle().boxes!.find((entry) => entry.box === first)!;
  assert.match(box.ask, /^told /);
  assert.equal(box.askReason, "a play is running");
  assert.match(idleWords(HOLDER, box, t.now()), /keeps the box; the put-back did not start: a play is running$/);
  refresh();
  const second = next(t).end!.box;
  assert.notEqual(second, first);
  done(t, second, "not-started", "a play is running");
  t.tick(MIN);
  refresh();
  assert.equal(next(t).end!.box, first, "the longest untried goes first");
  t.done();
});

test("a program cut off: the lease lapses, and the next pass says failed while the record is there, ended when it is not", () => {
  for (const cleared of [false, true]) {
    const { t } = overdue();
    next(t);
    t.waitThrough(END_LEASE_MS - MIN, "A11-1046");
    next(t);
    assert.equal(t.idle().boxes![0]!.ask, "ending", "not while the lease lasts");
    if (cleared) t.setTrials([]);
    t.waitThrough(2 * MIN, "A11-1046");
    next(t);
    if (cleared) assert.equal(t.idle().history.at(-1)!.outcome, "its trial there was ended and the box put back");
    else assert.match(t.idle().boxes![0]!.askReason!, /cut off/);
    t.done();
  }
});

test("end-done: a box, an outcome, and a reason unless it went well", () => {
  const t = rig({ boxes: ["w2"] });
  for (const args of [["w2"], ["w2", "maybe"], ["w2", "ok", "r", "more"]]) assert.match(t.run("trial-end-done", ...args).stderr, /usage/);
  for (const args of [["w2", "failed"], ["w2", "not-started", "x".repeat(201)]]) assert.match(t.run("trial-end-done", ...args).stderr, /has a reason/);
  t.done();
});

test("the figures: seconds idle per box, waits not yet satisfied, and which idle boxes are kept", () => {
  const t = rig({ boxes: ["w2", "w3", "w4"], onTrial: ["w2", "w3"] });
  const deps = () => ({ ...t.deps, store: t.store, ledger: t.ledger, idleFleet: t.idleFleet, sweep: t.sweep, asleep: t.asleep, waits: t.waits, trials: t.deps.trials!, known: t.deps.known!, now: t.now });
  t.wait("A11-1046");
  assert.equal(trialFigures(deps())!.waiting, 0, "a free box satisfies it");
  t.wait("A11-1047");
  t.answer("trial-keep", "w3", "--label", HOLDER, "--for", "1h", "--reason", "r");
  assert.deepEqual(trialFigures(deps()), { boxes: [{ box: "w2", idleSeconds: 3600, kept: false }, { box: "w3", idleSeconds: 3600, kept: true }], waiting: 1, idleMinutesWhileJobWaits: 0 });
  writeFileSync(t.waits.path, "{");
  assert.equal(trialFigures(deps()), null);
  writeFileSync(t.waits.path, `{"version":1,"waits":[],"asks":[],"keeps":[],"lastBusy":{},"history":[]}`);
  t.fleet.broken = "gone";
  assert.equal(trialFigures(deps()), null);
  t.done();
});

test("the program's limit, the deploy's follow and the unit's timeout each outlast the one inside it", () => {
  const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.equal(DEPLOY_LIMIT_MS, END_DEPLOY_MS);
  const follow = /^const DEFAULT_PLAYBOOK_TIMEOUT_MS = (\d+) \* 60 \* 1000;$/m.exec(read("../fleet-playbook.ts"))!;
  assert.ok(Number(follow[1]) * MIN < END_DEPLOY_MS && END_DEPLOY_MS < END_LEASE_MS);
  const unit = /^TimeoutStartSec=(\d+)min$/m.exec(read("../../ansible/files/a11ign-fleet-trial-ends.service"))!;
  assert.ok(Number(unit[1]) * MIN > END_DEPLOY_MS);
});

test("only a capture waiter that names the box holds it back, not a maintenance run or one for any box", () => {
  for (const [kind, want] of [["maintain", { named: ["w2"] }], ["capture", { count: 1 }], ["capture", { named: ["w9"] }]] satisfies ["maintain" | "capture", Want][]) {
    const { t } = overdue();
    t.ledger.enqueue({ id: "j", holder: "j", kind, label: "A11-7", want, enqueuedAt: t.now() });
    assert.equal(next(t).end?.box, "w2", `${kind} ${JSON.stringify(want)}`);
    t.done();
  }
});

test("a long reason a box could not be booked is cut to the limit, and a reason of exactly the limit is taken", () => {
  const { t } = overdue();
  const take = t.ledger.tryTake.bind(t.ledger);
  t.ledger.tryTake = (spec) => { take({ ...spec, id: "c", holder: "c".repeat(300), kind: "capture" }); return take(spec); };
  next(t);
  assert.equal(t.record().asks[0]!.notStarted!.reason.length, 200);
  t.done();
  const other = overdue().t;
  next(other);
  done(other, "w2", "failed", "x".repeat(200));
  other.done();
});

test("a cut-off put-back lets the next box be booked", () => {
  const { t, refresh } = overdue(["w2", "w3"], 2);
  const first = next(t).end!.box;
  t.waitThrough(END_LEASE_MS + MIN, "A11-1046", "--boxes", "2");
  refresh();
  const after = next(t).end!.box;
  assert.notEqual(after, first);
  t.done();
});

test("end-done touches only the put-back of the box it names", () => {
  const { t } = overdue(["w2", "w3"], 2);
  const first = next(t).end!.box;
  const other = first === "w2" ? "w3" : "w2";
  const asks = t.record().asks;
  done(t, other, "failed", "not the one being ended");
  assert.deepEqual(t.record().asks, asks);
  assert.deepEqual(maintained(t), [first]);
  t.done();
});

test("a new trial on the box is not the one that was being ended", () => {
  const { t } = overdue();
  next(t);
  t.setTrials([trialOn("w2", "A11-2000", new Date(t.now()).toISOString())]);
  done(t, "w2", "ok");
  assert.equal(t.record().asks.length, 0);
  t.done();
});

test("a failed put-back is not recorded as ended although the record has gone", () => {
  const { t } = overdue();
  next(t);
  t.setTrials([]);
  done(t, "w2", "failed", "the read-back failed");
  assert.equal(t.record().asks[0]!.failed!.reason, "the read-back failed");
  t.done();
});

test("end-done refuses when the trial records cannot be read, and keeps the box booked", () => {
  const { t } = overdue();
  next(t);
  writeFileSync(t.trialsPath, "{");
  assert.match(t.run("trial-end-done", "w2", "ok").stderr, /not JSON/);
  assert.deepEqual(maintained(t), ["w2"]);
  t.done();
});

test("the answer to end-next names the box, the holder and the ask, and the lease is labelled with the holder", () => {
  const { t } = overdue();
  const { id } = t.record().asks[0]!;
  assert.deepEqual(next(t), { end: { box: "w2", holder: HOLDER, ask: id }, unread: null });
  const live = t.ledger.live();
  assert.ok(live.ok);
  assert.deepEqual(live.ledger.leases.map((lease) => lease.label), [HOLDER]);
  t.done();
});

test("a booking clears why the box could not be booked before", () => {
  const { t, refresh } = overdue();
  t.ledger.enqueue({ id: "j", holder: "j", kind: "capture", label: "A11-7", want: { named: ["w2"] }, enqueuedAt: t.now() });
  next(t);
  t.ledger.releaseAll("j");
  refresh();
  assert.equal(next(t).end?.box, "w2");
  assert.equal(t.idle().boxes![0]!.askReason, null);
  t.done();
});

test("a cut-off put-back is recorded as failed at the time it is found, and is no longer being ended", () => {
  const { t, refresh } = overdue();
  next(t);
  t.waitThrough(END_LEASE_MS + MIN, "A11-1046");
  refresh();
  next(t);
  const [ask] = t.record().asks;
  assert.deepEqual([ask!.endingSince, ask!.failed!.at], [null, t.now()]);
  t.done();
});

test("a box leased to a capture is passed over, and the next overdue box is booked", () => {
  const { t } = overdue(["w2", "w3"], 2);
  t.ledger.tryTake({ id: "c", holder: "c", kind: "capture", label: "A11-7", boxes: ["w2"], ttlMs: 60 * MIN });
  assert.equal(next(t).end?.box, "w3");
  assert.deepEqual(t.asked().map(([box]) => box), ["w3"], "the second reading still sees another box's lease");
  t.done();
});

test("a box that comes free while the put-back runs its two readings is asked about, at either of them", () => {
  for (const when of ["before", "between"] as const) {
    const two = rig({ boxes: ["w2", "w3"] });
    const hold = () => two.ledger.tryTake({ id: "c", holder: "c", kind: "capture", label: "A11-7", boxes: ["w3"], ttlMs: 60 * MIN });
    hold();
    two.told(two.wait("A11-1046", "--boxes", "2").asks[0]!);
    two.waitThrough(11 * MIN, "A11-1046", "--boxes", "2");
    if (when === "before") two.ledger.releaseAll("c");
    else {
      hold();
      const take = two.ledger.tryTake.bind(two.ledger);
      two.ledger.tryTake = (spec) => { two.ledger.releaseAll("c"); return take(spec); };
    }
    assert.equal(next(two).end?.box, "w2", when);
    assert.deepEqual(two.asked().map(([box]) => box).sort(), ["w2", "w3"], when);
    two.done();
  }
});

test("the figures count a ticket with no free box at all, and no longer count one whose wait lapsed", () => {
  const t = rig({ boxes: ["w2"] });
  t.job(named("w2"));
  t.wait("A11-1046");
  assert.equal(trialFigures({ ...t.deps, now: t.now } as TrialDeps)!.waiting, 1);
  t.tick(6 * MIN);
  assert.equal(trialFigures({ ...t.deps, now: t.now } as TrialDeps)!.waiting, 0);
  t.done();
});

test("end-done answers with the box and the outcome, and a failed one is dated", () => {
  const { t } = overdue();
  next(t);
  t.tick(MIN);
  assert.deepEqual(done(t, "w2", "failed", "the read-back failed"), { box: "w2", outcome: "failed" });
  assert.equal(t.record().asks[0]!.failed!.at, t.now());
  t.done();
});

test("the figures say of a box that came free since the last pass that it has been idle for no time yet", () => {
  const t = rig({ boxes: ["w2"] });
  t.ledger.tryTake({ id: "c", holder: "c", kind: "capture", label: "A11-7", boxes: ["w2"], ttlMs: 60 * MIN });
  t.wait("A11-1046");
  t.ledger.releaseAll("c");
  assert.deepEqual(trialFigures({ ...t.deps, now: t.now } as TrialDeps)!.boxes, [{ box: "w2", idleSeconds: 0, kept: false }]);
  t.done();
});

test("A11-1094: a record of our NVDA alone, which the put-back keeps, does not say the trial still stands", () => {
  const { t } = overdue();
  next(t);
  const [standing] = JSON.parse(readFileSync(t.trialsPath, "utf8")) as TrialRecord[];
  t.setTrials([{ ...standing!, release: NO_WORKER_TRIAL, code: NO_WORKER_TRIAL, core: NO_WORKER_TRIAL, ownNvda: "a.addon (run 1)" }]);
  done(t, "w2", "ok");
  assert.deepEqual(t.record().asks, [], "the ask is closed, not left as a failed end");
  t.done();
});
