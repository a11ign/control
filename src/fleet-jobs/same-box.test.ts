/** THE RULE OF `--same-box-as` (A11-1119), pure: which captures may go where, which boxes are still wanted, and when none can come. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./runner.fixture.ts";
import { followerCaptures, putOn, sameBox, sourceOf, takeBack } from "./same-box.ts";
import type { Source } from "./same-box.ts";
import type { CaptureEntry, CaptureStatus, JobStateFile } from "./types.ts";

const [A, B] = ["https://x.test/a", "https://x.test/b"] as const;
const entry = (page: string, box: string, status: CaptureStatus = "done", pass = 1): CaptureEntry =>
  ({ page, pass, file: "f.json", box, status, ...(status === "pending" ? {} : { startedAt: "2026-12-29T10:00:00.000Z" }) });
const stateOf = (captures: CaptureEntry[], over: Partial<JobStateFile> = {}): JobStateFile =>
  ({ version: 1, state: "running", boxes: ["w2", "w3"], readings: {}, dropped: [], captures, notes: [], startedAt: null, ...over });
const source = (captures: CaptureEntry[], over: Partial<JobStateFile> = {}, ended = false): Source => ({ id: "fj-first", named: ["w2", "w3"], state: stateOf(captures, over), ended });
const follower = (pages: string[] = [A, B], passes = 1) => ({ captures: followerCaptures(pages, passes), dropped: [] as { box: string; reason: string }[] });
const said = (s: Source, f = follower()) => {
  const answer = sameBox(s, f);
  return { ready: answer.ready.map((p) => `${p.entry.page} ${p.entry.pass} ${p.box}${p.moved ? ` from ${p.moved.from}` : ""}`), wanted: answer.wanted.sort(), stranded: answer.stranded };
};

test("a capture goes where the source's was made once that has ended, and only once its box has nothing left for the source", () => {
  assert.deepEqual(said(source([entry(A, "w2"), entry(B, "w3", "dispatched")])), { ready: [`${A} 1 w2`], wanted: ["w2", "w3"], stranded: null });
  assert.deepEqual(said(source([entry(A, "w2"), entry(B, "w2", "pending")])).ready, []);
});

test("a capture that failed on its box counts as that box's", () => {
  assert.deepEqual(said(source([entry(A, "w2", "failed"), entry(B, "w3")])).ready, [`${A} 1 w2`, `${B} 1 w3`]);
});

test("before the source starts, the boxes it named are wanted and nothing is ready; a count names none", () => {
  const queued: Source = { id: "fj-first", named: ["w2", "w3"], state: null, ended: false };
  assert.deepEqual(said(queued), { ready: [], wanted: ["w2", "w3"], stranded: null });
  assert.deepEqual(said({ ...queued, named: [] }).wanted, []);
});

test("a box lost to either job hands its page to the box with the least to do and no other pass of it", () => {
  const read = [entry(A, "w2"), entry(B, "w3")];
  assert.deepEqual(said(source(read, { dropped: [{ box: "w3", reason: "failing" }] })).ready, [`${A} 1 w2`, `${B} 1 w2 from w3`]);
  assert.deepEqual(said(source(read), { ...follower(), dropped: [{ box: "w3", reason: "asleep" }] }).ready, [`${A} 1 w2`, `${B} 1 w2 from w3`]);
  const twoPasses = source([entry(A, "w2"), entry(A, "w3", "done", 2)], { boxes: ["w2", "w3", "w4"], dropped: [{ box: "w3", reason: "failing" }] });
  assert.deepEqual(said(twoPasses, follower([A], 2)).ready, [`${A} 1 w2`, `${A} 2 w4 from w3`]);
});

test("a capture the source never sent is read by no box: it waits while the source runs, and moves once it has ended", () => {
  const read = [entry(A, "w2"), entry(B, "w3", "pending")];
  assert.deepEqual(said(source(read)).ready, [`${A} 1 w2`]);
  assert.deepEqual(said(source(read, { state: "cancelled" }, true)).ready, [`${A} 1 w2`, `${B} 1 w3 from null`]);
});

test("with no box left, the captures wait while the source may still find one, and are stranded once it has ended", () => {
  const read = [entry(A, "w2"), entry(B, "w3")];
  const dropped = [{ box: "w2", reason: "failing" }, { box: "w3", reason: "asleep" }];
  assert.equal(said(source(read, { dropped })).stranded, null);
  assert.equal(said(source(read, { dropped }, true)).stranded, "w2: failing; w3: asleep");
});

test("a source that cannot be read is one that ended with nothing", () => {
  assert.equal(said({ id: "fj-first", named: [], state: null, ended: true }).stranded, "fj-first ended without a box");
});

test("putting captures on their boxes keeps what moved, one line for each page and pass, and says when two passes share a box", () => {
  const state = stateOf(followerCaptures([A], 2));
  const [one, two] = state.captures as [CaptureEntry, CaptureEntry];
  const moved = { page: A, pass: 2, from: "w3", to: "w2", reason: "w3 dropped: failing" };
  putOn(state, [{ entry: one, box: "w2", moved: null }, { entry: two, box: "w2", moved }]);
  assert.deepEqual([state.moved, state.notes], [[moved], ["no other box can come, so two passes of 1 page share a box"]]);
  takeBack(state.captures, "w2");
  assert.deepEqual(state.captures.map((c) => c.box), ["", ""]);
  putOn(state, [{ entry: two, box: "w3", moved: null }]);
  assert.deepEqual(state.moved, []);
});

test("a box that leaves takes back only what it had not sent", () => {
  const captures = [entry(A, "w2", "done"), entry(B, "w2", "pending")];
  takeBack(captures, "w2");
  assert.deepEqual(captures.map((c) => c.box), ["w2", ""]);
});

test("a moved pass goes to the box with no other pass of its page, although that box has more to do", () => {
  const captures = [entry(A, "w2"), entry(A, "w3", "done", 2), entry(B, "w4"), entry(B, "w4", "done", 2)];
  const s = source(captures, { boxes: ["w2", "w3", "w4"], dropped: [{ box: "w3", reason: "failing" }] });
  assert.ok(said(s, follower([A, B], 2)).ready.includes(`${A} 2 w4 from w3`));
});

test("a source whose request is gone or unreadable has ended, so its follower does not wait for it", () => {
  const t = harness();
  assert.deepEqual(sourceOf(t.store, "fj-20250101T000000Z-000000"), { id: "fj-20250101T000000Z-000000", named: [], state: null, ended: true });
  const unreadable = t.submit({ kind: "named", names: ["w2"] }, { version: 99 as never });
  assert.equal(sourceOf(t.store, unreadable).ended, true);
  t.done();
});
