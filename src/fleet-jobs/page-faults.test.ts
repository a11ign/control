/** WHICH FAILED CAPTURES THE PAGE CAUSED (A11-843): each code, the modal evidence `structure-sweeps-skipped` needs, and the codes held to the worker's own. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { FAULT } from "@a11ign/screenreader-worker/capture-faults";
import { PAGE_FAULT, causedByPage } from "./page-faults.ts";

const selfCheck = (behindModal: unknown) => ({ event: "structureSelfCheck", checked: true, hasStructure: true, structureFound: 0, behindModal });
const skipped = (...diagnostics: unknown[]) => ({ error: "the structure is empty", fault: "structure-sweeps-skipped", diagnostics });

test("a JavaScript dialog and an ending on the error page are the page's", () => {
  for (const fault of ["page-js-dialog", "ended-on-error-page"]) assert.equal(causedByPage({ fault }), true, fault);
});

test("a renderer over its limit is the page's when a process was measured over it, and the box's when its memory could not be read", () => {
  const ended = (mark: Record<string, unknown>) => ({ fault: "renderer-over-limit", diagnostics: [{ event: "browserEnded", ...mark }] });
  assert.equal(causedByPage(ended({ why: "a browser process is over the memory limit", mb: 5300, limitMb: 2048 })), true);
  assert.equal(causedByPage(ended({ why: "the browser's memory could not be read", error: "timeout", ticks: 3 })), false);
  assert.equal(causedByPage({ fault: "renderer-over-limit" }), false);
});

test("skipped structure sweeps are the page's when a modal dialog held a heading or a link of it", () => {
  assert.equal(causedByPage(skipped({ event: "pageState" }, selfCheck({ heading: 2, link: 3 }))), true);
  assert.equal(causedByPage(skipped(selfCheck({ heading: 1, link: 0 }))), true);
  assert.equal(causedByPage(skipped(selfCheck({ heading: 0, link: 1, linkCounted: 1 }))), true);
});

test("skipped structure sweeps with no modal to explain them are the box's", () => {
  assert.equal(causedByPage(skipped(selfCheck(null))), false);
  assert.equal(causedByPage(skipped(selfCheck({ heading: 0, link: 0 }))), false);
  assert.equal(causedByPage(skipped({ event: "pageState", behindModal: { heading: 2, link: 3 } })), false, "only the self check's mark is read");
  assert.equal(causedByPage({ fault: "structure-sweeps-skipped" }), false);
});

test("the last structureSelfCheck mark decides", () => {
  const held = selfCheck({ heading: 2, link: 3 });
  assert.equal(causedByPage(skipped(held, selfCheck(null))), false);
  assert.equal(causedByPage(skipped(selfCheck(null), held)), true);
});

test("an unknown code, no code, and a missing or malformed body are the box's", () => {
  for (const body of [{ fault: "page-unreachable" }, { fault: "low-memory" }, { fault: "page-typed-into" }, { fault: "new-code" }, { fault: null }, {}, null, undefined, "page-js-dialog", 500]) {
    assert.equal(causedByPage(body), false, JSON.stringify(body));
  }
  assert.equal(causedByPage({ fault: "structure-sweeps-skipped", diagnostics: "none" }), false);
  assert.equal(causedByPage(skipped(null, 7)), false);
});

test("every code written here is the worker package's code of the same name", () => {
  const workers: Record<string, string> = FAULT;
  for (const [name, code] of Object.entries(PAGE_FAULT)) assert.equal(workers[name], code, name);
});
