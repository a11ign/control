/**
 * WHO IS ASKED FOR AN IDLE TRIAL BOX, AND WHEN ITS TRIAL MAY END (A11-1092), through the `fleet trial` commands of `remote.ts` over a stand-in fleet
 * (`waits.fixture.ts`), and through the `fleet` command.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXIT, main, realDeps } from "../fleet-jobs/cli.ts";
import { holderOf, ledgerClaims } from "../fleet-jobs/claims.ts";
import { JobStore } from "../fleet-jobs/store.ts";
import { remote } from "../fleet-jobs/remote.ts";
import { TRIAL_SUBCOMMANDS } from "./client.ts";
import type { JobRequest } from "../fleet-jobs/types.ts";
import type { IdleAnswer } from "./commands.ts";
import { readInputs } from "./inputs.ts";
import { WaitStore, emptyRecord, waitsPathFromEnv } from "./store.ts";
import { HOLDER, MIN, T0, at, named, rig, trialOn } from "./waits.fixture.ts";

const boxesOf = (asks: { box: string }[]): string[] => asks.map((ask) => ask.box);

test("an idle trial box and one waiter: one ask, naming the box, the waiter and how to keep it; no second ask on the next pass", () => {
  const t = rig({ boxes: ["w2"] });
  const [ask] = t.wait("A11-1046").asks;
  assert.deepEqual([ask!.box, ask!.holder, ask!.waiting, ask!.idleSince, ask!.toldAt], ["w2", HOLDER, ["A11-1046"], at(T0 - 60 * MIN), null]);
  assert.equal(ask!.text, `w2, on your trial (${HOLDER}), has been idle since ${at(T0 - 60 * MIN)} (60 min), and A11-1046 waits for a box. `
    + "If within 10 minutes of this message you submit no job for the box and do not keep it, your trial on it may be ended and the box put back to production. "
    + `To keep it: fleet trial keep w2 --label ${HOLDER} --for 1h --reason "<why you need it>"`);
  t.tick(MIN);
  assert.deepEqual(t.wait("A11-1046").asks.map((a) => a.id), [ask!.id], "not told yet, so it is handed out again");
  t.told(ask!);
  assert.deepEqual(t.wait("A11-1046").asks, []);
  assert.equal(t.record().asks.length, 1);
  t.done();
});

test("an ask nobody delivered never ends a trial; a delivered one does at ten minutes and not a second before", () => {
  const t = rig({ boxes: ["w2"] });
  const [ask] = t.wait("A11-1046").asks;
  t.tick(3 * MIN);
  t.wait("A11-1046");
  t.tick(MIN);
  assert.equal(t.endable(), null, "not told");
  const { toldAt } = t.told(ask!);
  t.tick(MIN);
  assert.equal(t.told(ask!).toldAt, toldAt, "a second call changes nothing");
  t.wait("A11-1046");
  t.waitThrough(9 * MIN - 1000, "A11-1046");
  assert.equal(t.endable(), null, "9 min 59 s after it was told");
  t.tick(1000);
  assert.equal(t.endable(), "w2");
  t.done();
});

test("a job of the holder that names the box closes the ask; one for another box does not", () => {
  const t = rig({ boxes: ["w2", "w3"], onTrial: ["w2", "w3"] });
  const [ask] = t.wait("A11-1046").asks;
  t.told(ask!);
  const other = ask!.box === "w2" ? "w3" : "w2";
  t.tick(MIN);
  t.job(named(other));
  t.wait("A11-1046");
  assert.equal(t.record().asks[0]!.id, ask!.id);
  t.job(named(ask!.box));
  t.wait("A11-1046");
  assert.deepEqual(t.asked(), []);
  assert.equal(t.record().history[0]!.outcome, "the box was in use");
  t.done();
});

test("a job the holder submitted for the box after it was told, and which ended before the next pass, still closes the ask", () => {
  const t = rig({ boxes: ["w2"] });
  const [ask] = t.wait("A11-1046").asks;
  t.told(ask!);
  t.tick(MIN);
  const id = t.job(named("w2"));
  t.state(id, [], { state: "failed", finishedAt: at(t.now()) });
  t.tick(10 * MIN);
  assert.equal(t.endable(), null);
  t.tick(-9 * MIN);
  t.wait("A11-1046");
  assert.equal(t.record().history[0]!.outcome, "the box was in use");
  t.done();
});

test("a box that was used and is idle again is asked about afresh, idle from the end of its last capture", () => {
  const t = rig({ boxes: ["w2"] });
  const [first] = t.wait("A11-1046").asks;
  t.told(first!);
  t.tick(2 * MIN);
  const id = t.job({ kind: "count", count: 1 }, { label: "A11-9" });
  t.state(id, [{ box: "w2", finishedAt: at(t.now()) }], { state: "done" });
  const freed = t.now();
  t.tick(MIN);
  const [again] = t.wait("A11-1046").asks;
  assert.equal(t.record().history[0]!.id, first!.id, "the question that was open is closed");
  assert.notEqual(again!.id, first!.id);
  assert.deepEqual([again!.idleSince, again!.toldAt], [at(freed), null]);
  t.done();
});

test("a box seen busy is idle from the last time it was seen so", () => {
  const t = rig({ boxes: ["w2"] });
  assert.ok(t.ledger.tryTake({ id: "m", holder: "fleet-freeze:1", kind: "maintain", label: "freeze", boxes: ["w2"] }).taken);
  t.wait("A11-1046");
  const seen = t.now();
  t.ledger.releaseAll("m");
  t.tick(5 * MIN);
  assert.equal(t.idle().boxes![0]!.idleSince, at(seen));
  t.done();
});

test("a keep holds until its time, and then the holder is asked again with ten new minutes", () => {
  const t = rig({ boxes: ["w2"] });
  const [first] = t.wait("A11-1046").asks;
  t.told(first!);
  const kept = t.answer<{ until: string }>("trial-keep", "w2", "--label", HOLDER, "--for", "1h", "--reason", "one more run after the build");
  assert.equal(kept.until, at(T0 + 60 * MIN));
  assert.equal(t.record().history[0]!.outcome, "the holder keeps the box");
  assert.deepEqual(t.waitThrough(59 * MIN, "A11-1046").asks, []);
  assert.deepEqual([t.idle().boxes![0]!.keptUntil, t.idle().boxes![0]!.keptReason, t.idle().boxes![0]!.ask], [kept.until, "one more run after the build", "none"]);
  t.tick(MIN);
  const [again] = t.wait("A11-1046").asks;
  assert.deepEqual([again!.box, again!.toldAt], ["w2", null]);
  assert.equal(t.idle().boxes![0]!.keptUntil, null);
  t.done();
});

test("a keep is refused without a reason, over 8 hours, without a time, or from a ticket that does not hold the box; it may be repeated", () => {
  const t = rig({ boxes: ["w2", "w3"], onTrial: ["w2"] });
  const keep = (box: string, label: string, ...rest: string[]) => t.run("trial-keep", box, "--label", label, ...rest);
  const refused: [ReturnType<typeof keep>, RegExp][] = [
    [keep("w2", HOLDER, "--for", "1h"), /--reason is required/],
    [keep("w2", HOLDER, "--for", "1h", "--reason", "  "), /--reason is required/],
    [keep("w2", HOLDER, "--for", "1h", "--reason", "a\nb"), /one line/],
    [keep("w2", HOLDER, "--for", "1h", "--reason", "x".repeat(201)), /at most 200/],
    [keep("w2", HOLDER, "--for", "9h", "--reason", "r"), /--for is at most 8h/],
    [keep("w2", HOLDER, "--reason", "r"), /--for is required/],
    [keep("w2", "A11-1046", "--for", "1h", "--reason", "r"), /w2 is on A11-1050's trial, not A11-1046's/],
    [keep("w3", HOLDER, "--for", "1h", "--reason", "r"), /w3 is on no trial/],
    [keep("w9", HOLDER, "--for", "1h", "--reason", "r"), /w9 is on no trial/],
    [keep("w2", "mine", "--for", "1h", "--reason", "r"), /--label is required, as the ticket key/],
  ];
  for (const [result, words] of refused) {
    assert.equal(result.code, 2, result.stdout);
    assert.match(result.stderr, words);
  }
  assert.deepEqual(t.record().keeps, []);
  assert.equal(keep("w2", HOLDER, "--for", "8h", "--reason", "x".repeat(200)).code, 0);
  assert.equal(keep("w2", HOLDER, "--for", "2h", "--reason", "again").code, 0);
  assert.deepEqual(t.record().keeps.map((k) => [k.reason, k.until]), [["again", T0 + 120 * MIN]]);
  t.done();
});

test("a keep about an earlier trial of the box does not hold on a new one", () => {
  const t = rig({ boxes: ["w2"] });
  t.answer("trial-keep", "w2", "--label", HOLDER, "--for", "8h", "--reason", "r");
  t.tick(MIN);
  t.setTrials([trialOn("w2", HOLDER, at(t.now()))]);
  assert.deepEqual(boxesOf(t.wait("A11-1046").asks), ["w2"]);
  t.done();
});

test("never idle: a capture under way, also one of a cancelled job", () => {
  const t = rig({ boxes: ["w2"] });
  const id = t.job({ kind: "count", count: 1 }, { label: "A11-9" });
  t.state(id, [{ box: "w2", status: "dispatched" }], { boxes: ["w2"] });
  t.store.markCancelled(id, at(T0));
  assert.deepEqual(t.wait("A11-1046").asks, []);
  assert.equal(t.idle().boxes![0]!.idleSince, null);
  t.done();
});

test("never idle: a queued job that names the box, whoever submitted it; a cancelled one does not count", () => {
  const t = rig({ boxes: ["w2"] });
  const id = t.job(named("w2"), { label: "A11-9" });
  assert.deepEqual(t.wait("A11-1046").asks, []);
  t.store.markCancelled(id, at(T0));
  assert.deepEqual(boxesOf(t.wait("A11-1046").asks), ["w2"]);
  t.done();
});

test("never idle: a lease of either exclusive kind; the drift check's shared read is not one", () => {
  for (const kind of ["maintain", "capture"] as const) {
    const t = rig({ boxes: ["w2"] });
    assert.ok(t.ledger.tryTake({ id: "m", holder: "fleet-freeze:1", kind, label: "x", boxes: ["w2"] }).taken);
    assert.deepEqual(t.wait("A11-1046").asks, [], kind);
    t.done();
  }
  const t = rig({ boxes: ["w2"] });
  assert.ok(t.ledger.tryTake({ id: "r", holder: "fleet-drift:1", kind: "read", label: "x", boxes: ["w2"] }).taken);
  assert.equal(t.wait("A11-1046").asks.length, 1);
  t.done();
});

test("a queued job of the holder that would be given the box keeps it: a trial job of the same release, not one of another and not a production job", () => {
  const trial = { layer: "nvda-worker", package: "p", version: "1.0.0", code: "new" } as const;
  const asksWith = (over: Partial<JobRequest>): number => {
    const t = rig({ boxes: ["w2"] });
    t.job({ kind: "count", count: 1 }, over);
    const { length } = t.wait("A11-1046").asks;
    t.done();
    return length;
  };
  assert.equal(asksWith({ trial }), 0);
  assert.equal(asksWith({ trial: { ...trial, code: "other" } }), 1);
  assert.equal(asksWith({}), 1);
  assert.equal(asksWith({ trial, label: "A11-9" }), 1, "another ticket's job that names no box is not the holder's");
});

test("a running job of the holder keeps a box only while it still waits for one it may use", () => {
  const trial = { layer: "nvda-worker", package: "p", version: "1.0.0", code: "new" } as const;
  const t = rig({ boxes: ["w2"] });
  const id = t.job({ kind: "count", count: 2 }, { trial });
  t.state(id, []);
  assert.equal(t.wait("A11-1046").asks.length, 1, "running and waiting for nothing");
  const request = t.store.readRequest(id) as { ok: true; value: JobRequest };
  ledgerClaims(t.ledger).enqueue(request.value);
  assert.deepEqual(t.wait("A11-1046").asks, []);
  t.state(id, [], { boxes: ["w2"], dropped: [{ box: "w2", reason: "r" }] });
  assert.equal(t.wait("A11-1046").asks.length, 1, "it has had the box, so it is not given it again");
  assert.ok(t.ledger.queued().some((w) => w.holder === holderOf(id)));
  t.done();
});

test("two tickets waiting at once are given two boxes, the longest idle to the one that began to wait first", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  t.setTrials([trialOn("w2", HOLDER, at(T0 - 10 * MIN)), trialOn("w3", HOLDER, at(T0 - 90 * MIN))]);
  t.fleet.broken = "not yet";
  t.wait("A11-1047");
  t.tick(MIN);
  t.wait("A11-1046");
  t.tick(MIN);
  t.fleet.broken = null;
  t.wait("A11-1046");
  assert.deepEqual(t.asked(), [["w3", ["A11-1047"]], ["w2", ["A11-1046"]]]);
  t.done();
});

test("two tickets and one idle box: one ask that names both, and a ticket that comes later does not ask again", () => {
  const t = rig({ boxes: ["w2"] });
  const [ask] = t.wait("A11-1046").asks;
  t.told(ask!);
  t.tick(MIN);
  assert.deepEqual(t.wait("A11-1047").asks, []);
  assert.deepEqual(t.asked(), [["w2", ["A11-1046", "A11-1047"]]]);
  assert.equal(t.record().asks[0]!.toldAt, T0, "the same question, still told");
  t.done();
});

test("a free box satisfies the waiter and no holder is asked; a second waiter lacks one", () => {
  const t = rig({ boxes: ["w2", "w3"], onTrial: ["w2"] });
  const first = t.wait("A11-1046");
  assert.deepEqual([first.free, first.asks], [["w3"], []]);
  t.tick(MIN);
  const second = t.wait("A11-1047");
  assert.deepEqual([second.free, boxesOf(second.asks), second.asks[0]!.waiting], [[], ["w2"], ["A11-1047"]]);
  t.done();
});

/** `box` switched off by our power-off after a proven wake, and found silent by the sweep that ran across it. */
function switchedOffUnderTheSweep(t: ReturnType<typeof rig>, box: string): void {
  t.fleet.unreachable = [box];
  t.fleet.asleep = { stamps: { [box]: T0 - 2 * MIN }, proofs: { [box]: T0 - 30 * MIN }, failedWakes: {} };
}

test("an asleep box that the sweep found silent is free to a waiting ticket", () => {
  const t = rig({ boxes: ["w2"], onTrial: [] });
  switchedOffUnderTheSweep(t, "w2");
  assert.deepEqual(t.wait("A11-1046").free, ["w2"]);
  t.done();
});

test("an asleep box on an idle trial that the sweep found silent is asked of its holder", () => {
  const t = rig({ boxes: ["w2"] });
  switchedOffUnderTheSweep(t, "w2");
  assert.deepEqual(boxesOf(t.wait("A11-1046").asks), ["w2"]);
  t.done();
});

test("a box that stops being wanted closes its ask: a box comes free, the wait lapses, or the wait is ended", () => {
  const asksAfter = (change: (t: ReturnType<typeof rig>) => void): number => {
    const t = rig({ boxes: ["w2", "w3"] });
    assert.ok(t.ledger.tryTake({ id: "busy", holder: "h", kind: "capture", label: "x", boxes: ["w3"], ttlMs: 60 * MIN }).taken);
    t.wait("A11-1046");
    assert.equal(t.record().asks.length, 1);
    change(t);
    const { length } = t.record().asks;
    t.done();
    return length;
  };
  assert.equal(asksAfter((t) => { t.setTrials([trialOn("w2")]); t.ledger.releaseAll("busy"); t.wait("A11-1046"); }), 0, "a box came free before anybody was told");
  assert.equal(asksAfter((t) => { t.tick(5 * MIN - 1000); t.wait("A11-9", "--box", "w3"); }), 1, "not lapsed yet");
  assert.equal(asksAfter((t) => { t.tick(5 * MIN); t.wait("A11-9", "--box", "w3"); }), 0, "lapsed");
  assert.equal(asksAfter((t) => { t.answer("trial-wait", "--label", "A11-1046", "--stop"); }), 0, "stopped");
});

test("a refreshed wait keeps the time it began, and one that lapsed begins again", () => {
  const t = rig({ boxes: ["w2"] });
  t.wait("A11-1046");
  t.tick(4 * MIN);
  t.wait("A11-1046");
  assert.equal(t.record().waits[0]!.since, T0);
  t.tick(5 * MIN);
  t.wait("A11-1046");
  assert.equal(t.record().waits[0]!.since, t.now());
  t.done();
});

test("a waiter that named boxes is matched only with those, and a holder is never asked because of its own wait", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  t.wait("A11-1046", "--box", "w3");
  assert.deepEqual(t.asked(), [["w3", ["A11-1046"]]]);
  const own = rig({ boxes: ["w2"] });
  const answer = own.wait(HOLDER);
  assert.deepEqual([answer.free, answer.asks], [["w2"], []], "its own trial box is free to it");
  assert.deepEqual(own.wait(HOLDER, "--boxes", "2").asks, []);
  t.done();
  own.done();
});

test("only as many boxes are asked for as are lacking; a parked box is asked for by nobody", () => {
  const t = rig({ boxes: ["w2", "w3", "w4"] });
  t.fleet.parked = ["w2"];
  assert.equal(t.wait("A11-1046", "--boxes", "1").asks.length, 1);
  t.wait("A11-1046", "--boxes", "3");
  assert.deepEqual(t.asked().map(([box]) => box).sort(), ["w3", "w4"]);
  t.done();
});

test("the incident: eleven boxes on one trial, 26 queued jobs that name none of two, one waiter: exactly one of the two is asked for", () => {
  const boxes = Array.from({ length: 11 }, (_, i) => `a11y-worker-${i + 4}`);
  const t = rig({ boxes });
  const others = boxes.filter((box) => !["a11y-worker-10", "a11y-worker-14"].includes(box));
  for (let i = 0; i < 26; i++) t.job(named(others[i % others.length]!), { label: HOLDER });
  const { asks } = t.wait("A11-1046");
  assert.equal(asks.length, 1);
  assert.ok(["a11y-worker-10", "a11y-worker-14"].includes(asks[0]!.box), asks[0]!.box);
  t.done();
});

/** A told and overdue ask, then one source broken: no ask opened for the second box, and nothing closed. */
function whenUnreadable(breakIt: (t: ReturnType<typeof rig>) => void, words: RegExp): void {
  const t = rig({ boxes: ["w2", "w3"] });
  const [ask] = t.wait("A11-1046").asks;
  t.told(ask!);
  breakIt(t);
  for (let i = 0; i < 2; i++) { t.tick(4 * MIN); t.wait("A11-1046", "--boxes", "2"); }
  t.tick(3 * MIN);
  const answer = t.wait("A11-1046", "--boxes", "2");
  assert.match(answer.unread!, words);
  assert.deepEqual([answer.asks, answer.free, t.record().asks.length], [[], null, 1]);
  assert.equal(t.record().waits.length, 1, "the wait is recorded all the same");
  assert.throws(() => t.endable(), words);
  const idle = t.idle();
  assert.match(idle.unread!, words);
  assert.equal(idle.boxes, null);
  t.done();
}

test("unreadable trial records: no ask and no ending", () => whenUnreadable((t) => writeFileSync(t.trialsPath, "{"), /trials\.json is not JSON/));
test("an unreadable ledger: no ask and no ending", () => whenUnreadable((t) => writeFileSync(t.ledger.path, "{"), /lease ledger is unreadable/));
test("an unreadable job: no ask and no ending", () => whenUnreadable((t) => writeFileSync(join(t.store.jobDir(t.job(named("w2"))), "request.json"), "{"), /request\.json is unreadable/));
test("an unreadable inventory: no ask and no ending", () => whenUnreadable((t) => { t.fleet.broken = "the inventory could not be read"; }, /inventory could not be read/));

test("a waits file nobody can read: nothing is asked or written over, and the status says so", () => {
  const t = rig({ boxes: ["w2"] });
  writeFileSync(t.waits.path, `{ "version": 2 }`);
  const result = t.run("trial-wait", "--label", "A11-1046", "--boxes", "1");
  assert.equal(result.code, 2);
  assert.match(result.stderr, /not a version 1 record of trial waits/);
  assert.equal(readFileSync(t.waits.path, "utf8"), `{ "version": 2 }`);
  const idle = t.idle();
  assert.match(idle.unread!, /not a version 1 record/);
  assert.equal(idle.boxes, null);
  t.done();
});

/** The record with its one ask marked as the put-back will mark it (step 2 of A11-1092). */
function marked(t: ReturnType<typeof rig>, mark: { endingSince?: number; failed?: { at: number; reason: string } }): void {
  t.waits.change((record) => ({ record: { ...record, asks: record.asks.map((ask) => ({ ...ask, ...mark })) }, answer: null }));
}

test("while one trial is being ended no other may be, the box cannot be kept, and its ask stands", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  const [first] = t.wait("A11-1046").asks;
  t.told(first!);
  marked(t, { endingSince: T0 });
  t.wait("A11-1046", "--boxes", "2");
  const second = t.record().asks.find((ask) => ask.id !== first!.id)!;
  t.told(second);
  t.waitThrough(11 * MIN, "A11-1046", "--boxes", "2");
  assert.equal(t.endable(), null);
  assert.equal(t.idle().boxes!.find((box) => box.box === first!.box)!.ask, "ending");
  assert.match(t.run("trial-keep", first!.box, "--label", HOLDER, "--for", "1h", "--reason", "r").stderr, /already being put back/);
  t.answer("trial-wait", "--label", "A11-1046", "--stop");
  assert.deepEqual(t.asked().map(([box]) => box), [first!.box]);
  t.done();
});

test("a put-back that failed is shown, not tried again, and another box is asked for instead", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  const [first] = t.wait("A11-1046").asks;
  t.told(first!);
  marked(t, { failed: { at: T0, reason: "the read-back failed" } });
  const { asks } = t.wait("A11-1046");
  t.tick(MIN);
  assert.deepEqual(boxesOf(asks), [first!.box === "w2" ? "w3" : "w2"]);
  assert.equal(t.endable(), null);
  const shown = t.idle().boxes!.find((box) => box.box === first!.box)!;
  assert.deepEqual([shown.ask, shown.askReason], ["could not be ended", "the read-back failed"]);
  t.answer("trial-keep", first!.box, "--label", HOLDER, "--for", "1h", "--reason", "r");
  assert.equal(t.record().asks.length, 2, "a keep does not take the failure away");
  t.done();
});

test("told: an ask that is closed or unknown is refused", () => {
  const t = rig({ boxes: ["w2"] });
  const [ask] = t.wait("A11-1046").asks;
  t.answer("trial-wait", "--label", "A11-1046", "--stop");
  const result = t.run("trial-told", ask!.id);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /no open ask/);
  assert.match(t.run("trial-told").stderr, /takes one ask id/);
  t.done();
});

test("wait: one of --boxes, --box or --stop, a ticket key, a whole number and known boxes", () => {
  const t = rig();
  const wait = (...args: string[]) => t.run("trial-wait", ...args);
  for (const [result, words] of [
    [wait("--label", "A11-1046"), /one of --boxes/], [wait("--label", "A11-1046", "--boxes", "1", "--stop"), /one of --boxes/],
    [wait("--label", "x", "--boxes", "1"), /--label is required/], [wait("--label", "A11-1046", "--boxes", "0"), /at least 1/],
    [wait("--label", "A11-1046", "--box", "w9"), /not boxes in the inventory: w9/], [wait("--label", "A11-1046", "--box", " , "), /box names/],
  ] as const) {
    assert.equal(result.code, 2);
    assert.match(result.stderr, words);
  }
  assert.deepEqual(t.record().waits, []);
  t.done();
});

test("idle: who waits, since when, and each ask that closed; it writes nothing, and the history keeps 30 days", () => {
  const t = rig({ boxes: ["w2"] });
  const [ask] = t.wait("A11-1046").asks;
  t.tick(MIN);
  const { toldAt } = t.told(ask!);
  const before = readFileSync(t.waits.path, "utf8");
  const open = t.idle();
  assert.deepEqual(open.boxes, [{ box: "w2", holder: HOLDER, idleSince: at(T0 - 60 * MIN), waiting: ["A11-1046"], ask: `told ${toldAt}`, askId: ask!.id,
    askReason: null, keptUntil: null, keptReason: null }]);
  assert.deepEqual(open.waits, [{ ticket: "A11-1046", want: { count: 1 }, since: at(T0) }]);
  assert.equal(readFileSync(t.waits.path, "utf8"), before);
  t.answer("trial-wait", "--label", "A11-1046", "--stop");
  assert.deepEqual(t.idle().history, [{ id: ask!.id, holder: HOLDER, box: "w2", idleSince: at(T0 - 60 * MIN), waiting: ["A11-1046"], waitingSince: at(T0),
    openedAt: at(T0), toldAt, endingSince: null, closedAt: at(T0 + MIN), outcome: "no ticket needs it" }]);
  t.tick(30 * 24 * 60 * MIN);
  t.wait("A11-1046");
  t.answer("trial-wait", "--label", "A11-1046", "--stop");
  assert.equal(t.idle().history.length, 1, "the older one has gone");
  t.done();
});

test("the fleet command: notices in lines and with --json, when there is one, none, or the fleet cannot be read", async () => {
  const t = rig({ boxes: ["w2"] });
  assert.equal((await fleet(t, "trial", "notices")).out, "no holder has anything to be told\n");
  const id = t.job({ kind: "count", count: 1 }, { label: "A11-9" });
  ledgerClaims(t.ledger).enqueue((t.store.readRequest(id) as { ok: true; value: JobRequest }).value);
  assert.match((await fleet(t, "trial", "notices")).out, /^notice tn-[0-9a-f]{8}, not told yet, for A11-1050:\n {2}Idle on your trial \(A11-1050\): w2 \(60 min\)\. /);
  assert.equal((JSON.parse((await fleet(t, "trial", "notices", "--json")).out) as { asks: unknown[] }).asks.length, 1);
  assert.match((await fleet(t, "trial", "wait", "--label", "A11-9", "--stop")).out, /\nnotice tn-[0-9a-f]{8}, not told yet, for A11-1050:\n/);
  t.fleet.broken = "no inventory";
  assert.equal((await fleet(t, "trial", "notices")).out, "nobody is told, because the fleet could not be read: no inventory\n");
  t.done();
});

/** The `fleet` command with its route turned back into this process's own `remote`. */
async function fleet(t: ReturnType<typeof rig>, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const results: ReturnType<typeof remote>[] = [];
  let out = "";
  let err = "";
  const code = await main(argv, { ...realDeps(), now: t.now, out: (text) => { out += text; }, err: (text) => { err += text; },
    transport: (args) => {
      const result = remote(args, t.deps);
      results.push(result);
      const script = "const [o, e, c] = process.argv.slice(1); process.stdout.write(o); process.stderr.write(e); process.exitCode = Number(c);";
      return { file: process.execPath, args: ["-e", script, result.stdout, result.stderr, String(result.code)] };
    } });
  return { code, out, err };
}

test("the fleet command: wait, told, keep and idle, in lines and with --json, and a refusal is exit 2", async () => {
  const t = rig({ boxes: ["w2"] });
  const waited = await fleet(t, "trial", "wait", "--label", "A11-1046", "--boxes", "1");
  assert.equal(waited.code, EXIT.OK, waited.err);
  assert.match(waited.out, /^A11-1046 waits; free for it now: none\nask (ta-[0-9a-f]{8}), not told yet, for A11-1050:\n {2}w2, on your trial/);
  const id = /ta-[0-9a-f]{8}/.exec(waited.out)![0];
  assert.equal((await fleet(t, "trial", "told", id)).out, `${id} told at ${at(T0)}\n`);
  assert.match((await fleet(t, "trial", "idle")).out,
    /^w2 {2}A11-1050 {2}idle 60 min; A11-1046 waits for a box; A11-1050 told 10:00Z, its trial here may be ended from 10:10Z unless it submits a job or keeps the box\nA11-1046 waits since .* for 1 box\(es\)\n$/);
  const json = await fleet(t, "trial", "idle", "--json");
  assert.equal((JSON.parse(json.out) as IdleAnswer).boxes![0]!.askId, id);
  const kept = await fleet(t, "trial", "keep", "w2", "--label", HOLDER, "--for", "30m", "--reason", "it's needed; see the ticket");
  assert.equal(kept.out, `w2 is kept by A11-1050 until ${at(T0 + 30 * MIN)}: it's needed; see the ticket\n`);
  assert.match((await fleet(t, "trial", "idle")).out, /kept by A11-1050 until 10:30Z: it's needed; see the ticket\n.*\nclosed .*: w2 \(A11-1050\), idle since .*: the holder keeps the box\n$/s);
  assert.equal((await fleet(t, "trial", "wait", "--label", "A11-1046", "--stop")).out, "A11-1046 waits no more\n");
  const refusal = await fleet(t, "trial", "keep", "w2", "--label", HOLDER, "--for", "30m");
  assert.deepEqual([refusal.code, refusal.out], [EXIT.USAGE, ""]);
  assert.match(refusal.err, /--reason is required/);
  const usage = await fleet(t, "trial", "end");
  assert.equal(usage.code, EXIT.USAGE);
  assert.match(usage.err, /^usage: fleet trial wait/);
  t.done();
});

test("a remote half with no waits configured refuses the trial commands", () => {
  const t = rig();
  const result = remote(["trial-idle"], { store: t.store, ledger: t.ledger });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /no trial waits are configured/);
  t.done();
});

test("every `fleet trial` subcommand the client names is one the remote half takes", async () => {
  const t = rig();
  assert.deepEqual([...TRIAL_SUBCOMMANDS].sort(), ["idle", "keep", "notices", "told", "wait"]);
  for (const sub of TRIAL_SUBCOMMANDS) {
    const { err } = await fleet(t, "trial", sub);
    assert.doesNotMatch(err, /^usage: /, sub);
  }
  t.done();
});

test("a holder once told is not told again when a box comes free for a moment, and nothing ends while one is free", () => {
  const t = rig({ boxes: ["w2", "w3"], onTrial: ["w2"] });
  const busy = () => assert.ok(t.ledger.tryTake({ id: "busy", holder: "h", kind: "capture", label: "x", boxes: ["w3"], ttlMs: 60 * MIN }).taken);
  busy();
  const [ask] = t.wait("A11-1046").asks;
  t.told(ask!);
  t.ledger.releaseAll("busy");
  t.waitThrough(11 * MIN, "A11-1046");
  assert.equal(t.endable(), null, "a box is free");
  assert.deepEqual([t.idle().boxes![0]!.ask, t.idle().boxes![0]!.waiting], ["none", []]);
  busy();
  assert.deepEqual(t.wait("A11-1046").asks, []);
  assert.deepEqual([t.record().asks[0]!.id, t.record().asks[0]!.toldAt], [ask!.id, T0]);
  assert.equal(t.endable(), "w2");
  t.done();
});

test("a wait that lapsed takes the holder's time with it: the same ticket or another asks afresh, and the status stops naming it", () => {
  for (const next of ["A11-1046", "A11-1047"]) {
    const t = rig({ boxes: ["w2"] });
    const [first] = t.wait("A11-1046").asks;
    t.told(first!);
    t.tick(11 * MIN);
    assert.deepEqual([t.idle().boxes![0]!.ask, t.idle().boxes![0]!.waiting, t.idle().waits], ["none", [], []]);
    const [again] = t.wait(next).asks;
    assert.notEqual(again!.id, first!.id, next);
    assert.equal(t.endable(), null, next);
    t.done();
  }
});

test("a later waiter that named the box already asked for moves the earlier one to another, so two are asked", () => {
  const t = rig({ boxes: ["w2", "w3"] });
  t.setTrials([trialOn("w2", HOLDER, at(T0 - 10 * MIN)), trialOn("w3", HOLDER, at(T0 - 90 * MIN))]);
  const [ask] = t.wait("A11-1046").asks;
  assert.equal(ask!.box, "w3");
  t.tick(MIN);
  assert.deepEqual(boxesOf(t.wait("A11-1047", "--box", "w3").asks).sort(), ["w2", "w3"]);
  assert.deepEqual(t.asked(), [["w3", ["A11-1047"]], ["w2", ["A11-1046"]]]);
  t.done();
});

test("a capture left `dispatched` by a job that has ended does not hold a box", () => {
  const t = rig({ boxes: ["w2"] });
  const id = t.job({ kind: "count", count: 1 }, { label: "A11-9" });
  t.state(id, [{ box: "w2", status: "dispatched" }], { state: "failed" });
  assert.equal(t.wait("A11-1046").asks.length, 1);
  t.done();
});

test("a holder's keep does not wait on records that say nothing about its trial", () => {
  const t = rig({ boxes: ["w2"] });
  t.wait("A11-1046");
  t.fleet.broken = "the drift record is not JSON";
  t.answer("trial-keep", "w2", "--label", HOLDER, "--for", "1h", "--reason", "r");
  writeFileSync(t.trialsPath, "{");
  assert.match(t.run("trial-keep", "w2", "--label", HOLDER, "--for", "1h", "--reason", "r").stderr, /trials\.json is not JSON/);
  t.done();
});

test("a job submitted while the pass is under way is not asked about from what was read before the lock", () => {
  const t = rig({ boxes: ["w2"] });
  const change = t.waits.change.bind(t.waits);
  t.waits.change = ((decideIt: Parameters<typeof change>[0]) => { t.job(named("w2")); return change(decideIt); }) as typeof change;
  assert.deepEqual(t.wait("A11-1046").asks, []);
  t.done();
});

test("a trial command is refused when any one record it needs is not configured; without `known` the inventory is the check", () => {
  const t = rig();
  for (const missing of ["ledger", "idleFleet", "sweep", "asleep", "waits", "trials"] as const) {
    const result = remote(["trial-idle"], { ...t.deps, [missing]: undefined });
    assert.deepEqual([result.code, result.stderr], [2, "no trial waits are configured\n"], missing);
  }
  const unknown = remote(["trial-wait", "--label", "A11-1046", "--box", "w9"], { ...t.deps, known: undefined });
  assert.match(unknown.stderr, /not boxes in the inventory: w9/);
  assert.equal(remote(["trial-wait", "--label", "A11-1046", "--box", "w2"], { ...t.deps, known: undefined }).code, 0);
  assert.match(t.run("trial-wait", "--boxes", "1").stderr, /: "" is not one/);
  assert.match(t.run("trial-wait", "--label", "nonsense", "--boxes", "1").stderr, /: "nonsense" is not one/);
  assert.equal(remote(["trial-wait", "--label", "A11-1046", "--box", "w9"], { ...t.deps, known: () => ["w9"] }).code, 0, "`known`, when given, is the check");
  assert.equal(remote(["trial-wait", "--label", "A11-1046", "--boxes", "1"], { ...t.deps, now: undefined }).code, 0, "the host's clock when none is handed in");
  assert.match(t.run("trial-wait", "--label", "A11-1046", "--boxes", "1.5").stderr, /whole number/);
  t.done();
});

test("a job that has ended without a capture does not hold a box it named", () => {
  const t = rig({ boxes: ["w2"] });
  const id = t.job(named("w2"), { label: "A11-9" });
  t.state(id, [], { state: "done" });
  assert.equal(t.wait("A11-1046").asks.length, 1);
  t.done();
});

test("ties go by number: of two tickets that began together A11-9 is before A11-10, however they arrived, and of two boxes w2 before w10", () => {
  for (const arrival of [["A11-10", "A11-9"], ["A11-9", "A11-10"]] as const) {
    const t = rig({ boxes: ["w10", "w2"] });
    t.fleet.broken = "not yet";
    for (const ticket of arrival) t.wait(ticket);
    t.fleet.broken = null;
    t.wait(arrival[0]);
    assert.deepEqual(t.asked(), [["w2", ["A11-9"]], ["w10", ["A11-10"]]], arrival.join());
    t.done();
  }
});

test("the job store: a submit still in flight and a damaged job the service has ended are passed over; an unreadable state or a missing store is not", () => {
  const t = rig({ boxes: ["w2"] });
  const read = (store: JobStore = t.store) => () => readInputs({ store, ledger: t.ledger, idleFleet: t.idleFleet, sweep: t.sweep, asleep: t.asleep });
  mkdirSync(t.store.jobDir("fj-20261025T090000Z-aaaaaa"));
  const ended = t.job(named("w2"));
  t.state(ended, [], { state: "failed" });
  writeFileSync(join(t.store.jobDir(ended), "request.json"), "{");
  assert.deepEqual(read()().jobs, []);
  t.state(ended, []);
  assert.throws(read(), /request\.json is unreadable/, "a damaged request of a job that has not ended may name a box");
  const running = t.job(named("w2"));
  writeFileSync(join(t.store.jobDir(running), "state.json"), "{");
  t.state(ended, [], { state: "failed" });
  assert.throws(read(), /state\.json is unreadable/);
  assert.throws(read(new JobStore(join(t.dir, "no-store"))), /there is no job store at/);
  t.done();
});

test("the waits file is the control plane's own unless the environment names another, and one that is not a whole record is unreadable", () => {
  assert.equal(waitsPathFromEnv({}), "/var/lib/a11y-fleet-trials/waits.json");
  assert.equal(waitsPathFromEnv({ A11Y_FLEET_WAITS_FILE: "/x/w.json" }), "/x/w.json");
  const t = rig();
  const whole = emptyRecord();
  for (const broken of [{ version: 2 }, { waits: {} }, { asks: null }, { keeps: 1 }, { history: "" }, { lastBusy: null }, { lastBusy: 3 }]) {
    writeFileSync(t.waits.path, JSON.stringify({ ...whole, ...broken }));
    assert.equal(t.waits.read().ok, false, JSON.stringify(broken));
  }
  writeFileSync(t.waits.path, "null");
  assert.equal(t.waits.read().ok, false);
  writeFileSync(t.waits.path, JSON.stringify(whole));
  assert.equal(t.waits.read().ok, true);
  t.done();
});

test("a lock file that holds no real pid is broken once it is old, and waited for while it is new", () => {
  const t = rig();
  const lock = `${t.waits.path.replace(/\.json$/, "")}.lock`;
  const waits = new WaitStore(t.waits.path, { lockWaitMs: 50 });
  for (const text of ["0", "1.5", "not a pid"]) {
    writeFileSync(lock, text);
    utimesSync(lock, new Date(Date.now() - 1000), new Date(Date.now() - 1000));
    assert.equal(waits.change(() => ({ record: null, answer: "taken" })), "taken", text);
  }
  const impatient = new WaitStore(t.waits.path, { lockWaitMs: 0 });
  writeFileSync(lock, String(process.pid));
  assert.throws(() => impatient.change(() => ({ record: null, answer: null })), /the trial waits lock is held/);
  t.done();
});

test("the lines name each free box, say a box is in use, and say what could not be read", async () => {
  const t = rig({ boxes: ["w2", "w3", "w4"], onTrial: ["w2"] });
  assert.equal((await fleet(t, "trial", "wait", "--label", "A11-1046", "--boxes", "2")).out, "A11-1046 waits; free for it now: w3, w4\n");
  assert.ok(t.ledger.tryTake({ id: "m", holder: "h", kind: "maintain", label: "x", boxes: ["w2"] }).taken);
  assert.match((await fleet(t, "trial", "idle")).out, /^w2 {2}A11-1050 {2}in use\n/);
  t.fleet.broken = "no inventory";
  assert.match((await fleet(t, "trial", "idle")).out, /^unread: no inventory\nA11-1046 waits since/);
  t.setTrials([]);
  t.fleet.broken = null;
  assert.match((await fleet(t, "trial", "idle")).out, /^no box is on trial\n/);
  t.done();
});
