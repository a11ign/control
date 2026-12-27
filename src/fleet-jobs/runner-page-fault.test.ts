/**
 * A CAPTURE THE PAGE ITSELF FAILS DOES NOT COUNT AGAINST ITS BOX (A11-843). The first test is the shape of fleet job fj-20261222T023733Z-17d718: three
 * pages held by a modal dialog took the only box out of the job, and the page after them was never sent.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { harness } from "./runner.fixture.ts";
import type { CaptureResult } from "./runner.ts";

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
