/**
 * A CAPTURE THE PAGE ITSELF FAILS DOES NOT COUNT AGAINST ITS BOX (A11-843). The first test is the shape of fleet job fj-20261222T023733Z-17d718: three
 * pages held by a modal dialog took the only box out of the job, and the page after them was never sent.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { flush, harness } from "./runner.fixture.ts";
import type { CaptureResult } from "./runner.ts";
import type { JobStateFile } from "./types.ts";

const url = (name: string): string => `https://x.test/${name}`;
const ok: CaptureResult = { status: 200, json: {} };
const boxFault: CaptureResult = { status: 500, json: { error: "NVDA would not start", fault: "screen-reader-start-failed" } };
const skippedSweeps = (behindModal: unknown): CaptureResult => ({
  status: 500,
  json: { error: "the structure is empty", fault: "structure-sweeps-skipped", diagnostics: [{ event: "structureSelfCheck", behindModal }] },
});
const modalPage = skippedSweeps({ heading: 2, link: 3 });
const badRequest: CaptureResult = { status: 400, json: { error: "bad probe" } };
const refusal: CaptureResult = { status: 429, json: { error: "a capture is already in progress" } };

/** One job on one box over one page for each answer, in order. */
async function answering(answers: CaptureResult[]) {
  const pages = answers.map((_, i) => url(`p${i}`));
  const t = harness({ capture: async (_box, body) => answers[pages.indexOf(body.url as string)]! });
  const id = t.submit({ kind: "count", count: 1 }, { pages });
  await t.drain();
  const state = t.state(id);
  t.done();
  return state;
}

test("three pages held by a modal dialog fail, the box stays, and the page after them is captured", async () => {
  const held = ["body", "field", "short"].map(url);
  const pages = [url("button"), ...held, url("ordinary")];
  const t = harness({ capture: async (_box, body) => (held.includes(body.url as string) ? modalPage : ok) });
  const id = t.submit({ kind: "count", count: 1 }, { pages });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.deepEqual(state.dropped, []);
  assert.deepEqual(state.captures.map((c) => [c.page, c.status]), pages.map((page) => [page, held.includes(page) ? "failed" : "done"]));
  for (const entry of state.captures.filter((c) => held.includes(c.page!))) {
    assert.equal(entry.error, "the structure is empty");
    assert.equal(entry.httpStatus, 500);
  }
  t.done();
});

test("a page's failure between box faults does not reset the count", async () => {
  for (const pageFailure of [modalPage, badRequest]) {
    const state = await answering([boxFault, boxFault, pageFailure, boxFault, ok]);
    assert.match(state.dropped[0]!.reason, /3 captures in a row failed on it/, `after a ${pageFailure.status}`);
    assert.match(state.captures[4]!.error!, /left the fleet/);
  }
});

test("a success still resets the count", async () => {
  const state = await answering([boxFault, boxFault, ok, boxFault, boxFault, ok]);
  assert.deepEqual(state.dropped, []);
});

test("skipped structure sweeps with no modal still take the box out", async () => {
  const noModal = skippedSweeps(null);
  const state = await answering([noModal, noModal, noModal, ok]);
  assert.equal(state.dropped.length, 1);
  assert.equal(state.state, "failed");
});

const sweptTo = (stop: string): CaptureResult => ({
  status: 500,
  json: {
    error: "the page has 0 headings and 1 links, but the structure is empty",
    fault: "structure-sweeps-skipped",
    diagnostics: [{ event: "sweep", type: "heading", prevStop: stop, nextStop: stop }, { event: "structureSelfCheck", behindModal: null }],
  },
});

test("five pages NVDA answered none for, twice each on two boxes, fail alone and both boxes stay (A11-1019)", async () => {
  const empty = ["end-main-empty-div", "empty-divs", "hidden-live-div", "live-div", "nothing"].map(url);
  const ordinary = ["one", "two", "three"].map(url);
  const emptyAnswer = sweptTo("exhausted");
  const t = harness({ capture: async (_box, body) => (empty.includes(body.url as string) ? emptyAnswer : ok) });
  const id = t.submit({ kind: "count", count: 2 }, { pages: [...empty, ...ordinary], passes: 2 });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.deepEqual(state.dropped, []);
  assert.equal(state.captures.length, 16);
  for (const entry of state.captures) {
    const isEmpty = empty.includes(entry.page!);
    assert.equal(entry.status, isEmpty ? "failed" : "done", entry.page);
    if (isEmpty) assert.equal(entry.error, "the page has 0 headings and 1 links, but the structure is empty");
  }
  t.done();
});

test("sweeps that all ended out of browse mode still take the box out", async () => {
  const broken = sweptTo("browseModeNotEstablished");
  const state = await answering([broken, broken, broken, ok]);
  assert.equal(state.dropped.length, 1);
  assert.equal(state.state, "failed");
});

test("a page's failure still resets the refusal count", async () => {
  let refusals = 0;
  const t = harness({ capture: async (_box, body) => {
    if (body.url === url("a") && refusals === 0) { refusals++; return refusal; }
    if (body.url === url("b") && refusals === 1) { refusals++; return refusal; }
    return body.url === url("a") ? modalPage : ok;
  } });
  const id = t.submit({ kind: "count", count: 1 }, { pages: [url("a"), url("b")] });
  await t.drain();
  assert.equal(refusals, 2, "positive control: the box refused both before and after the page's failure");
  assert.deepEqual(t.state(id).dropped, []);
  t.done();
});

test("a case job's group goes on on its box after a page fault in it", async () => {
  const ids = ["one", "two", "three", "four"];
  const t = harness({ capture: async (_box, body) => (body.url === url("four") ? ok : modalPage) });
  const id = t.submit({ kind: "count", count: 1 }, { pages: [], cases: ids.map((name) => ({ id: name, group: "g", url: url(name), body: {} })) });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.deepEqual(state.dropped, []);
  assert.deepEqual(state.captures.map((c) => [c.case, c.box, c.status]), ids.map((name) => [name, "w2", name === "four" ? "done" : "failed"]));
  t.done();
});

/** The faults that may be the page's or the box's (A11-1071). */
const EITHERS = ["focus-walk-deadline", "page-not-calmed", "browse-mode-not-proven", "page-typed-into", "page-never-answered", "page-never-drew", "page-not-read"];
const either = (fault = "focus-walk-deadline"): CaptureResult => ({ status: 500, json: { error: fault, fault } });

test("three pages with a fault that may be the page's leave the only box in the job, and the page after them is captured", async () => {
  for (const fault of EITHERS) {
    const state = await answering([either(fault), either(fault), either(fault), ok]);
    assert.deepEqual(state.dropped, [], fault);
    assert.deepEqual(state.captures.map((c) => c.status), ["failed", "failed", "failed", "done"], fault);
  }
});

test("such a fault neither adds to a box's row of faults nor resets it", async () => {
  assert.deepEqual((await answering([boxFault, either(), boxFault, ok])).dropped, [], "it did not add: two box faults are two");
  const state = await answering([boxFault, either(), boxFault, boxFault, ok]);
  assert.match(state.dropped[0]!.reason, /3 captures in a row failed on it/);
  assert.match(state.captures[4]!.error!, /left the fleet/);
});

/**
 * One job on w2 and w3, its captures ended one at a time and in the order given, each with its own answer. With one pass `w2` gets the 1st, 3rd and 5th
 * page and `w3` the others; with two each box gets every page, in order.
 */
async function inTurn(turns: [box: string, page: string, answer: CaptureResult][], { passes = 1, names = ["a", "b", "c", "d", "e", "f"], boxes = 2 } = {}) {
  const open = new Map<string, { page: string; end: (answer: CaptureResult) => void }>();
  const t = harness({ capture: (box, body) => new Promise((resolve) => open.set(box.name, { page: body.url as string, end: resolve })) });
  const id = t.submit({ kind: "count", count: boxes }, { pages: names.map(url), passes });
  await t.runner.tick();
  await flush();
  for (const [box, page, answer] of turns) {
    const capture = open.get(box);
    assert.equal(capture?.page, url(page), `${box} has ${page} in flight`);
    open.delete(box);
    capture!.end(answer);
    await flush();
  }
  const state = t.state(id);
  while (open.size) for (const [box, capture] of open) { open.delete(box); capture.end(ok); await flush(); }
  await t.runner.settled();
  t.done();
  return state;
}

const droppedOf = (state: JobStateFile): string[] => state.dropped.map((d) => d.box);

test("three such faults on pages another box had captured already take the box out", async () => {
  for (const fault of EITHERS) {
    const state = await inTurn([
      ["w2", "a", either(fault)], ["w3", "a", ok],
      ["w3", "b", ok], ["w3", "c", ok],
    ], { passes: 2, names: ["a", "b", "c", "d"] });
    assert.deepEqual(droppedOf(state), [], `positive control: one proven fault is one, ${fault}`);
    const proven = await inTurn([
      ["w3", "a", ok], ["w3", "b", ok], ["w3", "c", ok],
      ["w2", "a", either(fault)], ["w2", "b", either(fault)], ["w2", "c", either(fault)],
    ], { passes: 2, names: ["a", "b", "c", "d"] });
    assert.deepEqual(droppedOf(proven), ["w2"], fault);
    assert.match(proven.dropped[0]!.reason, new RegExp(`3 captures in a row failed on it; the last: ${fault}`));
  }
});

test("three such faults take the box out when another box captures their pages afterwards, at the third", async () => {
  const faults: Parameters<typeof inTurn>[0] = [["w2", "a", either()], ["w2", "b", either()], ["w2", "c", either()]];
  const opts = { passes: 2, names: ["a", "b", "c", "d"] };
  assert.deepEqual(droppedOf(await inTurn([...faults, ["w3", "a", ok], ["w3", "b", ok]], opts)), [], "two of the three pages are proven");
  const state = await inTurn([...faults, ["w3", "a", ok], ["w3", "b", ok], ["w3", "c", ok]], opts);
  assert.deepEqual(droppedOf(state), ["w2"]);
  assert.match(state.dropped[0]!.reason, /3 captures in a row failed on it/);
});

test("a success on the box clears its waiting faults", async () => {
  const state = await inTurn([
    ["w2", "a", either()], ["w2", "b", either()], ["w2", "c", either()], ["w2", "d", ok],
    ["w3", "a", ok], ["w3", "b", ok], ["w3", "c", ok],
  ], { passes: 2, names: ["a", "b", "c", "d"] });
  assert.deepEqual(droppedOf(state), []);
});

test("a success on another page proves no waiting fault", async () => {
  const state = await inTurn([
    ["w2", "a", either()], ["w2", "c", either()], ["w2", "e", either()],
    ["w3", "b", ok], ["w3", "d", ok], ["w3", "f", ok],
  ]);
  assert.deepEqual(droppedOf(state), []);
});

test("a fault another box had too is not proven by that box's failure", async () => {
  const state = await inTurn([
    ["w3", "a", either()], ["w3", "b", either()], ["w3", "c", either()],
    ["w2", "a", either()], ["w2", "b", either()], ["w2", "c", either()],
  ], { passes: 2, names: ["a", "b", "c", "d"] });
  assert.deepEqual(droppedOf(state), []);
});

test("an each-box job counts a fault of a page another box captured", async () => {
  const t = harness({ capture: async (box) => (box.name === "w2" ? either() : ok) });
  const id = t.submit({ kind: "count", count: 2 }, { pages: ["a", "b", "c", "d"].map(url), eachBox: true });
  await t.drain();
  assert.deepEqual(droppedOf(t.state(id)), ["w2"]);
  t.done();
});

test("a case job's case is its own page: another case of the same URL proves nothing", async () => {
  const cases = ["one", "two", "three", "four", "five", "six"].map((id, i) => ({ id, group: i % 2 ? "h" : "g", url: url("same"), body: { id } }));
  const t = harness({ capture: async (_box, body) => (["one", "three", "five"].includes(body.id as string) ? either() : ok) });
  const id = t.submit({ kind: "count", count: 2 }, { pages: [], cases });
  await t.drain();
  const state = t.state(id);
  assert.deepEqual(state.captures.filter((c) => c.status === "failed").map((c) => c.case), ["one", "three", "five"]);
  assert.equal(new Set(state.captures.filter((c) => c.status === "failed").map((c) => c.box)).size, 1, "positive control: one box failed all three");
  assert.deepEqual(state.dropped, []);
  t.done();
});

test("pages another box captured prove nothing of a different page's fault", async () => {
  const state = await inTurn([
    ["w3", "b", ok], ["w3", "d", ok], ["w3", "f", ok],
    ["w2", "a", either()], ["w2", "c", either()], ["w2", "e", either()],
  ]);
  assert.deepEqual(droppedOf(state), []);
});

test("a box's own capture of a page proves nothing of its fault on it", async () => {
  // The same page four times on one box, as when two passes of a page come to share one.
  const answers = [ok, either(), either(), either()];
  let sent = 0;
  const t = harness({ capture: async () => answers[sent++]! });
  const id = t.submit({ kind: "count", count: 1 }, { pages: ["a", "a", "a", "a"].map(url) });
  await t.drain();
  assert.equal(sent, 4);
  assert.deepEqual(t.state(id).dropped, []);
  t.done();
});

test("a waiting fault is counted once, however many boxes capture its page afterwards", async () => {
  const state = await inTurn([
    ["w2", "a", either()], ["w3", "a", ok], ["w4", "a", ok],
    ["w2", "b", either()], ["w3", "b", ok],
  ], { passes: 3, names: ["a", "b", "c", "d"], boxes: 3 });
  assert.deepEqual(droppedOf(state), []);
});
