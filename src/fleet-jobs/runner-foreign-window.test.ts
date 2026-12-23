/**
 * A PAGE REFUSED FOR A FOREIGN WINDOW GOES TO ANOTHER BOX, ONCE (A11-910). In fleet job fj-20261223T102139Z-2611ce two boxes held Edge's "Restore pages"
 * window in front, and each page captured on them was lost.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { harness, tick } from "./runner.fixture.ts";
import { outcomeOf } from "./runner.ts";
import type { CaptureResult } from "./runner.ts";
import type { Box } from "./types.ts";

const url = (name: string): string => `https://x.test/${name}`;
const ok: CaptureResult = { status: 200, json: {} };
const NAMED = 'a window that is not the page is in front: "Restore pages" (msedge.exe)';
const foreign: CaptureResult = { status: 500, json: { error: NAMED, fault: "foreign-window" } };
const otherFault: CaptureResult = { status: 500, json: { error: "NVDA would not start", fault: "screen-reader-start-failed" } };
const refusal: CaptureResult = { status: 429, json: { error: "a capture is already in progress" } };

type Answer = (box: string, page: string) => CaptureResult;

async function run(answer: Answer, { boxes, pages, cases }: { boxes: number; pages?: string[]; cases?: string[] }) {
  const asked: string[] = [];
  const t = harness({ capture: async (box: Box, body) => {
    asked.push(`${box.name} ${(body.url as string).split("/").at(-1)}`);
    return answer(box.name, (body.url as string).split("/").at(-1)!);
  } });
  const id = t.submit({ kind: "count", count: boxes }, cases
    ? { pages: [], cases: cases.map((name) => ({ id: name, group: "g", url: url(name), body: {} })) }
    : { pages: pages!.map(url) });
  await t.drain();
  const state = t.state(id);
  const record = (file: string) => t.store.readRecord(id, file);
  return { state, asked, record, done: t.done };
}

test("outcomeOf: only a 5xx that says foreign-window is one", () => {
  assert.equal(outcomeOf(500, undefined, foreign.json), "foreign-window");
  assert.equal(outcomeOf(500, undefined, otherFault.json), "box-failed");
  assert.equal(outcomeOf(400, undefined, foreign.json), "page-failed");
});

test("the page is captured on the other box, with one bounce naming the window and no failed record", async () => {
  const t = await run((box) => (box === "w2" ? foreign : ok), { boxes: 2, pages: ["a", "b"] });
  const first = t.state.captures.find((c) => c.page === url("a"))!;
  assert.deepEqual([first.box, first.status, first.error], ["w3", "done", undefined]);
  assert.deepEqual(first.bounces!.map((b) => [b.box, b.reason, b.fault]), [["w2", `a foreign window: ${NAMED}`, "foreign-window"]]);
  assert.deepEqual(t.state.captures.map((c) => c.status), ["done", "done"]);
  assert.deepEqual(t.state.dropped, []);
  t.done();
});

test("a second foreign window on the same capture is a failed record, and it goes no further round the fleet", async () => {
  const t = await run((_box, page) => (page === "a" ? foreign : ok), { boxes: 3, pages: ["a", "b", "c"] });
  const first = t.state.captures.find((c) => c.page === url("a"))!;
  assert.deepEqual([first.status, first.httpStatus, first.error, first.bounces!.length], ["failed", 500, NAMED, 1]);
  assert.equal(t.asked.filter((line) => line.endsWith(" a")).length, 2);
  assert.ok(t.record(first.file), "the failed capture has its record");
  assert.deepEqual(t.state.dropped, []);
  t.done();
});

test("with no other live box the page is tried once more on the same one, and one page's own window does not take the box out", async () => {
  const t = await run((_box, page) => (page === "a" ? foreign : ok), { boxes: 1, pages: ["a", "b"] });
  assert.deepEqual(t.asked, ["w2 a", "w2 a", "w2 b"]);
  assert.deepEqual(t.state.captures.map((c) => c.status), ["failed", "done"]);
  assert.deepEqual(t.state.dropped, []);
  t.done();
});

test("two in a row take the box off the job, naming the window, and its pages move", async () => {
  const t = await run((box) => (box === "w2" ? foreign : ok), { boxes: 2, pages: ["a", "b", "c", "d", "e", "f"] });
  assert.equal(t.state.state, "done");
  assert.deepEqual(t.state.dropped, [{ box: "w2", reason:
    `2 captures in a row were refused, timed out or met a foreign window; health: no reason given; the last window: a foreign window: ${NAMED}` }]);
  assert.equal(t.asked.filter((line) => line.startsWith("w2 ")).length, 2);
  assert.deepEqual(t.state.captures.map((c) => [c.box, c.status]), t.state.captures.map(() => ["w3", "done"]));
  t.done();
});

test("a refusal and then a foreign window are two in a row", async () => {
  let asked = 0;
  const t = await run((box) => (box !== "w2" ? ok : asked++ === 0 ? refusal : foreign), { boxes: 2, pages: ["a", "b", "c", "d"] });
  assert.match(t.state.dropped[0]!.reason, /^2 captures in a row were refused, timed out or met a foreign window/);
  t.done();
});

test("a success between two windows keeps the box", async () => {
  const t = await run((box, page) => (box === "w2" && (page === "a" || page === "e") ? foreign : ok), { boxes: 2, pages: ["a", "b", "c", "d", "e", "f"] });
  assert.deepEqual(t.asked.filter((line) => line.startsWith("w2 ")), ["w2 a", "w2 c", "w2 e"], "positive control: w2 met both windows, with a success between");
  assert.deepEqual(t.state.dropped, []);
  t.done();
});

test("a case job keeps the case on its box and tries it there once more", async () => {
  let asked = 0;
  const t = await run(() => (asked++ === 0 ? foreign : ok), { boxes: 2, cases: ["one", "two"] });
  const box = t.state.captures[0]!.box;
  assert.deepEqual(t.asked, [`${box} one`, `${box} one`, `${box} two`]);
  assert.deepEqual(t.state.captures.map((c) => c.status), ["done", "done"]);
  t.done();
});

test("a box that keeps showing the window leaves a case job too", async () => {
  const t = await run(() => foreign, { boxes: 1, cases: ["one", "two", "three"] });
  assert.equal(t.state.dropped.length, 1);
  assert.match(t.state.dropped[0]!.reason, /met a foreign window/);
  assert.equal(t.asked.length, 3, "one tried twice, then two, and three is never sent");
  assert.match(t.state.captures[2]!.error!, /left the fleet/);
  t.done();
});

test("another 5xx is a failed record at once, as before", async () => {
  const t = await run((_box, page) => (page === "a" ? otherFault : ok), { boxes: 2, pages: ["a", "b"] });
  const first = t.state.captures.find((c) => c.page === url("a"))!;
  assert.deepEqual([first.status, first.bounces], ["failed", undefined]);
  assert.equal(t.asked.filter((line) => line.endsWith(" a")).length, 1);
  t.done();
});

test("two passes of a page that opens its own window fail, and both boxes stay", async () => {
  const t = harness({ capture: async (_box, body) => (body.url === url("a") ? foreign : ok) });
  const id = t.submit({ kind: "count", count: 2 }, { pages: ["a", "b", "c", "d"].map(url), passes: 2 });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.deepEqual(state.dropped, []);
  assert.deepEqual(state.captures.filter((c) => c.status === "failed").map((c) => c.page), [url("a"), url("a")]);
  t.done();
});

test("a window between box faults neither resets their count nor adds to it", async () => {
  const answers = [otherFault, otherFault, foreign, foreign, ok];
  let asked = 0;
  const t = await run(() => answers[asked++]!, { boxes: 1, pages: ["a", "b", "c", "d", "e"] });
  assert.match(t.state.dropped[0]!.reason, /^3 captures in a row failed on it/);
  assert.equal(asked, 4);
  t.done();
});

test("the second window's page has moved off its box before the box is asked why it is leaving", async () => {
  let windows = 0;
  let healthAfter = 0;
  const boxOfB: string[] = [];
  let read: () => string = () => "";
  const t = harness({
    capture: async (box) => (box.name === "w2" ? (windows++, foreign) : ok),
    health: async (box) => {
      if (box.name === "w2" && windows === 2 && ++healthAfter === 1) boxOfB.push(read());
      return { busy: false };
    },
  });
  const id = t.submit({ kind: "count", count: 2 }, { pages: ["a", "b", "c", "d", "e", "f"].map(url) });
  read = () => t.state(id).captures.find((c) => c.bounces && c.page === url("c"))!.box;
  await t.drain();
  assert.deepEqual(boxOfB, ["w3"]);
  t.done();
});

test("a box the drift record takes out while it is asked why it is leaving is dropped once", async () => {
  let windows = 0;
  let asked = 0;
  let drifting = false;
  const t = harness({
    capture: async (box) => { await tick(); return box.name === "w2" ? (windows++, foreign) : ok; },
    drift: (): Record<string, string> => (drifting ? { w2: "off the manifest" } : {}),
    health: async (box) => {
      // The first ask after the second window is the wait for idle; the next is the leaving box's reason.
      if (box.name === "w2" && windows === 2 && ++asked === 2) {
        drifting = true;
        for (let i = 0; i < 20; i++) await tick();
      }
      return { busy: false };
    },
  });
  const id = t.submit({ kind: "count", count: 2 }, { pages: Array.from({ length: 40 }, (_, i) => url(`p${i}`)) });
  await t.drain();
  assert.deepEqual(t.state(id).dropped, [{ box: "w2", reason: "off the manifest" }]);
  t.done();
});
