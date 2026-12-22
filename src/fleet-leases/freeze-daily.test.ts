/**
 * ONE FIRING OF THE DAILY FREEZE (A11-244, A11-835). A real ledger in a temp directory, an injected clock, a wake that sends no packet, and a fake `ansible-playbook`
 * that records which boxes it was started on and writes the record `freeze.yml` writes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LeaseLedger } from "./ledger.ts";
import { batchRecordOf, fire, playbookRunner, runFiring, wakerOf } from "./freeze-daily.ts";
import type { FreezeDeps } from "./freeze-daily.ts";
import { parseFreezeDay } from "./freeze-day.ts";
import type { Firing } from "./freeze-day.ts";
import { signalsOf } from "./booking.ts";
import type { WakeResult } from "../fleet-wake.ts";

const HOUR = 3_600_000;
const START = Date.parse("2026-10-26T04:11:00Z");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "freeze-daily-"));
  const clock = { at: START };
  const ledger = new LeaseLedger(join(dir, "ledger.json"), { now: () => clock.at });
  return { dir, clock, ledger, dayPath: join(dir, "runs", "day.json"), done: () => rmSync(dir, { recursive: true, force: true }) };
}
type Setup = ReturnType<typeof setup>;

/** A capture holding `boxes` for as long as the test says: its lease outlives any day-long wait unless it is released. */
const capture = (ledger: LeaseLedger, id: string, boxes: string[]) =>
  ledger.tryTake({ id, holder: `fleet-jobs:${id}`, kind: "capture", label: id, boxes, ttlMs: 48 * HOUR });
const queueJob = (t: Setup, id: string, box: string, enqueuedAt: number) =>
  t.ledger.enqueue({ id, holder: `fleet-jobs:${id}`, kind: "capture", label: id, want: { named: [box] }, enqueuedAt, ttlMs: 48 * HOUR });

type Verdict = { frozen?: string[]; putBack?: Record<string, string[]>; unreachable?: string[]; failed?: string[] };
type Play = { boxes: string[]; during: Record<string, string[]> };

/** A fake `freeze.yml`: records the batch, notes who holds each box while it runs, and writes what `says` answers, or no record for `null`. Its exit status is the play's own. */
function fakePlaybook(t: Setup, says: (boxes: string[]) => Verdict | null = (boxes) => ({ frozen: boxes }), status?: number) {
  const plays: Play[] = [];
  let running = 0;
  const run: FreezeDeps["runPlaybook"] = async (boxes, recordPath) => {
    running += 1;
    assert.equal(running, 1, "one play at a time");
    plays.push({ boxes: [...boxes], during: t.ledger.held() });
    const verdict = says(boxes);
    if (verdict) writeFileSync(recordPath, JSON.stringify({ checkedAt: new Date(t.clock.at).toISOString(), scope: boxes.join(","), frozen: [], putBack: {}, unreachable: [], failed: [], ...verdict }));
    running -= 1;
    return status ?? (verdict === null || verdict.unreachable?.length || verdict.failed?.length ? 2 : 0);
  };
  return { plays, run, batches: () => plays.map(({ boxes }) => boxes) };
}

const noWake: FreezeDeps["wake"] = async (boxes) => assert.fail(`nothing is to be woken here: ${boxes}`);
/** The clock moves by the poll; `at[n]` runs after the nth poll. */
function pollsOf(t: Setup, at: Record<number, () => void> = {}) {
  const polls = { count: 0, sleep: async (ms: number) => { t.clock.at += ms; polls.count += 1; at[polls.count]?.(); } };
  return polls;
}
const drive = (t: Setup, boxes: string[], runPlaybook: FreezeDeps["runPlaybook"], over: Partial<FreezeDeps> = {}): Promise<Firing> =>
  runFiring({ ledger: t.ledger, boxes, runPlaybook, wake: noWake, now: () => t.clock.at, heartbeat: () => () => {}, sleep: pollsOf(t).sleep, ...over });

test("a box a capture holds is frozen in a later batch, once that lease is released", async () => {
  const t = setup();
  const play = fakePlaybook(t);
  assert.equal(capture(t.ledger, "job-a", ["w2"]).taken, true);
  const polls = pollsOf(t, { 3: () => t.ledger.releaseAll("job-a") });
  const firing = await drive(t, ["w1", "w2", "w3"], play.run, { sleep: polls.sleep });
  assert.deepEqual(play.batches(), [["w1", "w3"], ["w2"]], "w1 and w3 first; w2 only after the capture let it go");
  assert.ok(polls.count >= 3, "it waited, polling, while the capture held w2");
  assert.deepEqual(firing, { frozen: ["w1", "w3", "w2"], putBack: {}, unfrozen: {} });
  const during = play.plays[0]!.during;
  assert.deepEqual(during.w2, ["fleet-jobs:job-a"]);
  for (const box of ["w1", "w3"]) assert.match(during[box]![0]!, /^fleet-freeze:/);
  assert.deepEqual([t.ledger.held(), t.ledger.queued()], [{}, []], "every lease is let go at the end, and nothing is left in the queue");
  t.done();
});

test("no two plays ever target one box, and a box is not run twice", async () => {
  const t = setup();
  const play = fakePlaybook(t);
  capture(t.ledger, "job-a", ["w1"]);
  capture(t.ledger, "job-b", ["w3"]);
  await drive(t, ["w1", "w2", "w3"], play.run, { sleep: pollsOf(t, { 2: () => t.ledger.releaseAll("job-a"), 4: () => t.ledger.releaseAll("job-b") }).sleep });
  assert.deepEqual(play.batches().flat().sort(), ["w1", "w2", "w3"]);
  t.done();
});

test("A11-835: a firing waits 45 minutes for a leased box and no longer, says who held it, and leaves the lease alone", async () => {
  const t = setup();
  const play = fakePlaybook(t);
  capture(t.ledger, "job-a", ["w2"]);
  const firing = await drive(t, ["w1", "w2", "w3"], play.run);
  assert.deepEqual(play.batches(), [["w1", "w3"]], "w2 was never run");
  assert.deepEqual(firing, { frozen: ["w1", "w3"], putBack: {}, unfrozen: { w2: { why: "never-free", reason: "fleet-jobs:job-a" } } });
  assert.equal(t.clock.at - START, 45 * 60_000);
  assert.deepEqual(t.ledger.queued(), [], "the freeze's waiter does not outlive the firing");
  assert.equal(t.ledger.leaseOf("job-a")?.holder, "fleet-jobs:job-a");
  t.done();
});

test("a job queued before the day began keeps its turn on a box; the freeze goes after it", async () => {
  const t = setup();
  const play = fakePlaybook(t);
  capture(t.ledger, "job-a", ["w2"]);
  queueJob(t, "job-b", "w2", START - 60_000);
  const polls = pollsOf(t, { 2: () => t.ledger.releaseAll("job-a"), 4: () => assert.equal(t.ledger.take("job-b", ["w2"]).taken, true, "job-b was served first"), 6: () => t.ledger.releaseAll("job-b") });
  assert.deepEqual((await drive(t, ["w2"], play.run, { sleep: polls.sleep })).frozen, ["w2"]);
  assert.deepEqual(play.batches(), [["w2"]]);
  assert.ok(polls.count >= 6, "the freeze waited for job-b as well");
  t.done();
});

test("A11-835: a later firing queues as of the day's first one, so a job that came between them does not go before it", async () => {
  const t = setup();
  const play = fakePlaybook(t);
  capture(t.ledger, "job-a", ["w2"]);
  queueJob(t, "job-b", "w2", START + HOUR / 2);
  t.clock.at = START + HOUR;
  const free = { 2: () => t.ledger.releaseAll("job-a") };
  assert.deepEqual((await drive(t, ["w2"], play.run, { queuedAt: START, sleep: pollsOf(t, free).sleep })).frozen, ["w2"]);
  // Control: queued as of now, the same firing waits behind job-b, which nobody serves here.
  capture(t.ledger, "job-c", ["w2"]);
  const behind = await drive(t, ["w2"], play.run, { sleep: pollsOf(t, { 2: () => t.ledger.releaseAll("job-c") }).sleep });
  assert.equal(behind.unfrozen.w2?.why, "never-free");
  t.done();
});

test("a ledger nobody can read holds every box: nothing is frozen, and every box is named with the reason", async () => {
  const t = setup();
  const play = fakePlaybook(t);
  writeFileSync(join(t.dir, "ledger.json"), "{ not json");
  const firing = await drive(t, ["w1", "w2"], play.run);
  assert.deepEqual([play.plays, firing.frozen], [[], []]);
  for (const box of ["w1", "w2"]) assert.match(firing.unfrozen[box]!.reason, /unreadable/);
  t.done();
});

test("a ledger that fails for good (its directory cannot be made) is not a quiet wait: the reason is logged and named", async () => {
  const t = setup();
  writeFileSync(join(t.dir, "blocker"), "a file, not a directory");
  const ledger = new LeaseLedger(join(t.dir, "blocker", "ledger.json"), { now: () => t.clock.at });
  const lines: string[] = [];
  const firing = await drive(t, ["w1"], fakePlaybook(t).run, { ledger, log: (line) => lines.push(line) });
  assert.match(firing.unfrozen.w1!.reason, /EEXIST|ENOTDIR|not a directory/i);
  assert.ok(lines.some((line) => /could not queue w1/.test(line)), lines.join("\n"));
  t.done();
});

// ---- waking ------------------------------------------------------------------------------------------------------------------------------------------

test("A11-835: a working box that is off is woken after the others are frozen, frozen under the same lease, and let go", async () => {
  const t = setup();
  const awake = new Set(["w1"]);
  const play = fakePlaybook(t, (boxes) => ({ frozen: boxes.filter((box) => awake.has(box)), unreachable: boxes.filter((box) => !awake.has(box)) }));
  const woken: { boxes: string[]; held: Record<string, string[]>; kept: boolean }[] = [];
  const firing = await drive(t, ["w1", "w2"], play.run, { wake: async (boxes) => {
    woken.push({ boxes, held: t.ledger.held(), kept: signalsOf(t.ledger).leasePending("w2") });
    awake.add("w2");
    return {};
  } });
  assert.deepEqual(firing, { frozen: ["w1", "w2"], putBack: {}, unfrozen: {} });
  assert.deepEqual(play.batches(), [["w1", "w2"], ["w2"]], "the box that is up does not wait for the wake");
  assert.deepEqual([woken.length, woken[0]!.boxes, Object.keys(woken[0]!.held), woken[0]!.kept], [1, ["w2"], ["w2"], true], "only the silent box, under a lease auto-off honours");
  assert.deepEqual([t.ledger.held(), t.ledger.queued()], [{}, []], "auto-off may power it down again");
  t.done();
});

test("A11-835: a box that stays silent is named, not run again, and a job queued meanwhile gets it while another box is still being frozen", async () => {
  const t = setup();
  let jobGotIt: boolean | null = null;
  const play = fakePlaybook(t, (boxes) => {
    if (boxes.length > 1) return { unreachable: boxes };
    jobGotIt = t.ledger.take("job-a", ["w2"]).taken;
    return { frozen: boxes };
  });
  const firing = await drive(t, ["w1", "w2"], play.run, { wake: async () => { queueJob(t, "job-a", "w2", t.clock.at); return { w2: "no-answer: ETIMEDOUT" }; } });
  assert.deepEqual(firing, { frozen: ["w1"], putBack: {}, unfrozen: { w2: { why: "not-reached", reason: "no-answer: ETIMEDOUT" } } });
  assert.deepEqual(play.batches(), [["w1", "w2"], ["w1"]]);
  assert.equal(jobGotIt, true);
  t.done();
});

test("A11-835: a silent box that a job takes before it can be woken is never-free and names the job, not unreached", async () => {
  const t = setup();
  const play = fakePlaybook(t, (boxes) => { queueJob(t, "job-a", "w1", START - 1); return { unreachable: boxes }; });
  const firing = await drive(t, ["w1"], play.run, { sleep: pollsOf(t, { 1: () => assert.equal(t.ledger.take("job-a", ["w1"], { ttlMs: 48 * HOUR }).taken, true) }).sleep });
  assert.deepEqual(firing.unfrozen, { w1: { why: "never-free", reason: "fleet-jobs:job-a" } });
  t.done();
});

test("A11-835: a box that wakes and still cannot be reached by the play is not woken twice", async () => {
  const t = setup();
  let wakes = 0;
  const firing = await drive(t, ["w1"], fakePlaybook(t, (boxes) => ({ unreachable: boxes })).run, { wake: async () => { wakes += 1; return {}; } });
  assert.deepEqual([wakes, firing.unfrozen.w1?.why], [1, "not-reached"]);
  t.done();
});

test("A11-835: the real waker counts a box as down only when Windows is not up, and one packet that cannot be sent loses no other box", async () => {
  const states: Record<string, string> = { a: "woken", b: "already-up", c: "never-ready", d: "not-listening", e: "busy", f: "no-answer", g: "no-mac", h: "moved", i: "came-up" };
  const targets = [...Object.keys(states), "z"].map((name) => ({ name, host: "192.0.2.1", mac: null }));
  const lines: string[] = [];
  const wake = wakerOf(targets, (line) => lines.push(line), async ([target]) => {
    if (target!.name === "z") throw new Error("ENETUNREACH 192.0.2.1");
    return [{ ...target!, state: states[target!.name]!, packets: 0, detail: "Request to http://192.0.2.1:8765/health timed out" } satisfies WakeResult];
  });
  const asleep = await wake(targets.map(({ name }) => name));
  assert.deepEqual(asleep, { f: "it did not wake (no-answer)", g: "it did not wake (no-mac)", h: "it did not wake (moved)", z: "the wake could not be sent" }, "no address: the board shows these");
  assert.equal(lines.filter((line) => line.includes("192.0.2.1")).length, Object.keys(asleep).length, "the journal has the detail");
});

// ---- what a play said --------------------------------------------------------------------------------------------------------------------------------

test("A11-835: a put-back that held is recorded and the box is frozen; a box that did not hold is not", async () => {
  const t = setup();
  const firing = await drive(t, ["w1", "w2"], fakePlaybook(t, () => ({ frozen: ["w1"], failed: ["w2"], putBack: { w1: ["wuauserv Start=4"] } })).run);
  assert.deepEqual([firing.frozen, firing.putBack, firing.unfrozen.w2?.why], [["w1"], { w1: ["wuauserv Start=4"] }, "not-held"]);
  t.done();
});

for (const [name, says, status] of [["wrote no record", () => null, 2], ["failed for a reason no box explains", (boxes: string[]) => ({ frozen: boxes }), 4], ["was killed after its record", (boxes: string[]) => ({ frozen: boxes }), null]] as const) {
  test(`A11-835: a play that ${name} leaves its boxes unfrozen, with no lease held between tries`, async () => {
    const t = setup();
    const play = fakePlaybook(t, says);
    const run: FreezeDeps["runPlaybook"] = async (boxes, path) => { await play.run(boxes, path); return status; };
    const between: unknown[] = [];
    const polls = pollsOf(t, { 1: () => between.push(t.ledger.held(), t.ledger.queued()) });
    const firing = await drive(t, ["w1"], run, { sleep: polls.sleep });
    assert.deepEqual([firing.frozen, firing.unfrozen.w1?.why], [[], "no-verdict"]);
    assert.ok(play.plays.length > 1, "it was tried again");
    assert.deepEqual(between, [{}, []]);
    t.done();
  });
}

test("a play that refuses before it freezes anything (the patch-running guard) is tried again after ten minutes, and then the boxes are frozen", async () => {
  const t = setup();
  let tries = 0;
  const play = fakePlaybook(t, (boxes) => (++tries === 1 ? null : { frozen: boxes }));
  const firing = await drive(t, ["w1", "w2"], play.run);
  assert.deepEqual(firing, { frozen: ["w1", "w2"], putBack: {}, unfrozen: {} });
  assert.deepEqual(play.batches(), [["w1", "w2"], ["w1", "w2"]]);
  assert.ok(t.clock.at - START >= 10 * 60_000);
  t.done();
});

test("A11-835: a box the play's record does not name has no verdict", async () => {
  const t = setup();
  assert.deepEqual((await drive(t, ["w1", "w2"], fakePlaybook(t, () => ({ frozen: ["w1"] })).run)).unfrozen, { w2: { why: "no-verdict", reason: "the play's record does not name it" } });
  t.done();
});

test("a play or a wake that throws still lets its boxes go", async () => {
  const t = setup();
  await assert.rejects(drive(t, ["w1"], async () => { throw new Error("spawn failed"); }), /spawn failed/);
  assert.deepEqual(t.ledger.held(), {});
  await assert.rejects(drive(t, ["w1"], fakePlaybook(t, (boxes) => ({ unreachable: boxes })).run, { wake: async () => { throw new Error("no socket"); } }), /no socket/);
  assert.deepEqual(t.ledger.held(), {});
  t.done();
});

test("batchRecordOf reads the shape freeze.yml writes, and nothing else", () => {
  assert.deepEqual(batchRecordOf(JSON.stringify({ checkedAt: "x", frozen: ["w1"], putBack: { w1: ["a"] }, unreachable: [], failed: ["w2"] })),
    { frozen: ["w1"], putBack: { w1: ["a"] }, unreachable: [], failed: ["w2"] });
  for (const text of [null, "", "[]", "not json", JSON.stringify({ frozen: ["w1"] })]) assert.equal(batchRecordOf(text), null, String(text));
});

// ---- the firings of a day ----------------------------------------------------------------------------------------------------------------------------

/** One firing at `time`, as the unit starts it, with its exit code, its log and the day it wrote. */
async function fireAt(t: Setup, time: string, over: { play: FreezeDeps["runPlaybook"]; wake?: FreezeDeps["wake"]; working?: string[]; parked?: string[] }) {
  t.clock.at = Date.parse(`2026-10-26T${time}:00Z`);
  const lines: string[] = [];
  const exit = await fire({ ledger: t.ledger, working: over.working ?? ["w1", "w2"], parked: over.parked ?? [], dayPath: t.dayPath, runPlaybook: over.play, wake: over.wake ?? noWake,
    now: () => t.clock.at, heartbeat: () => () => {}, sleep: pollsOf(t).sleep, log: (line) => lines.push(line) });
  return { exit, log: lines.join("\n"), day: parseFreezeDay(readFileSync(t.dayPath, "utf8"))! };
}

test("A11-835: a silent box is tried again by the next firing, which leaves the frozen one alone, and fails only from 20:00", async () => {
  const t = setup();
  const play = fakePlaybook(t, (boxes) => ({ frozen: boxes.filter((box) => box === "w1"), unreachable: boxes.filter((box) => box === "w2") }));
  const wake = async () => ({ w2: "no-answer" });
  assert.equal((await fireAt(t, "04:11", { play: play.run, wake })).exit, 0);
  assert.equal((await fireAt(t, "05:11", { play: play.run, wake })).exit, 0);
  assert.deepEqual(play.batches(), [["w1", "w2"], ["w2"]]);
  const verdict = await fireAt(t, "20:11", { play: play.run, wake });
  assert.equal(verdict.exit, 1);
  assert.match(verdict.log, /MISSED: w2 since 2026-10-26T20:11.*not-reached: no-answer/);
  t.done();
});

test("A11-835: with every working box frozen today a firing touches nothing, and still dates the day", async () => {
  const t = setup();
  const play = fakePlaybook(t);
  await fireAt(t, "04:11", { play: play.run });
  const idle = await fireAt(t, "22:11", { play: play.run });
  assert.deepEqual([idle.exit, play.plays.length, idle.day.checkedAt], [0, 1, "2026-10-26T22:11:00.000Z"]);
  assert.match(idle.log, /nothing to do/);
  t.done();
});

test("A11-835: a parked box is named in the day and the log, and gets no lease, wake or play", async () => {
  const t = setup();
  const play = fakePlaybook(t);
  const { exit, day, log } = await fireAt(t, "20:11", { play: play.run, working: ["w1"], parked: ["w2"] });
  assert.deepEqual([exit, day.parked, day.frozen, play.batches()], [0, ["w2"], ["w1"], [["w1"]]]);
  assert.deepEqual(Object.keys(play.plays[0]!.during), ["w1"]);
  assert.match(log, /parked, so left alone: w2/);
  t.done();
});

test("A11-835: a day that cannot be read is said, and today starts again", async () => {
  const t = setup();
  await fireAt(t, "04:11", { play: fakePlaybook(t).run });
  writeFileSync(t.dayPath, "{ half");
  const { log, day } = await fireAt(t, "05:11", { play: fakePlaybook(t).run });
  assert.match(log, /could not be read, so the boxes it said were missed/);
  assert.deepEqual(day.frozen, ["w1", "w2"]);
  assert.ok(existsSync(t.dayPath));
  t.done();
});

// ---- the real spawn (playbookRunner), run against a stand-in `ansible-playbook` -----------------------------------------------------------------

/** A stand-in program that records its argv and working directory, then behaves as `body` says. */
function standIn(body: string) {
  const dir = mkdtempSync(join(tmpdir(), "stand-in-"));
  const program = join(dir, "ansible-playbook");
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/argv"\npwd > "${dir}/cwd"\n${body}\n`);
  chmodSync(program, 0o755);
  return { dir, program, argv: () => readFileSync(join(dir, "argv"), "utf8").trim().split("\n"), cwd: () => readFileSync(join(dir, "cwd"), "utf8").trim(), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the real spawn runs `freeze.yml` with --limit and the batch's record path, from the ansible directory, and returns the play's exit status", async () => {
  const play = standIn("exit 0");
  const work = mkdtempSync(join(tmpdir(), "ansible-dir-"));
  try {
    const status = await playbookRunner({ program: play.program, cwd: work })(["w1", "w3"], "/tmp/x/record.json");
    assert.equal(status, 0);
    assert.deepEqual(play.argv(), ["freeze.yml", "--limit", "w1,w3", "-e", "freeze_record_path=/tmp/x/record.json"]);
    assert.equal(play.cwd(), work.replace(/\/$/, ""));
    // a play that exits non-zero (a box not reached) comes back as that status, so the run fails on it
    const failing = standIn("exit 2");
    assert.equal(await playbookRunner({ program: failing.program, cwd: work })(["w1"], "/tmp/x/r.json"), 2);
    failing.done();
  } finally { play.done(); rmSync(work, { recursive: true, force: true }); }
});

test("the real spawn's default is the repository's own ansible/ directory and the real `freeze.yml` is there", () => {
  const dir = new URL("../../ansible/", import.meta.url);
  assert.ok(readFileSync(new URL("freeze.yml", dir), "utf8").includes("freeze_record_path"), "the play the wrapper starts, and the var it overrides, exist where the default cwd points");
});

test("the real spawn kills a hung play at its timeout and reports `null`, and reports `null` for a program that cannot start", async () => {
  const hung = standIn("exec sleep 30");
  const work = mkdtempSync(join(tmpdir(), "ansible-dir-"));
  try {
    const began = Date.now();
    assert.equal(await playbookRunner({ program: hung.program, cwd: work, timeoutMs: 300 })(["w1"], "/tmp/x/r.json"), null, "killed by the timeout: no status");
    assert.ok(Date.now() - began < 10_000, "and it did not wait for the 30 s sleep");
    assert.equal(await playbookRunner({ program: join(work, "no-such-program"), cwd: work })(["w1"], "/tmp/x/r.json"), null, "a program that cannot start");
  } finally { hung.done(); rmSync(work, { recursive: true, force: true }); }
});
