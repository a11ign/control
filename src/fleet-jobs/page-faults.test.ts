/** WHICH FAILED CAPTURES THE PAGE CAUSED (A11-843): each code and the evidence it needs. `scripts/page-fault-codes.test.ts` holds the codes to the worker's own. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { causedByPage, mayBeThePages } from "./page-faults.ts";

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

const sweep = (prevStop: unknown = "exhausted", nextStop: unknown = "exhausted") => ({ event: "sweep", type: "link", found: 0, prevStop, nextStop });

test("skipped structure sweeps are the page's when NVDA answered every sweep with none, with no modal", () => {
  assert.equal(causedByPage(skipped({ event: "pageState" }, sweep(), sweep(), selfCheck(null))), true);
  assert.equal(causedByPage(skipped(sweep())), true);
  assert.equal(causedByPage(skipped(sweep(), { event: "structural", headings: 0, landmarks: 0, formFields: 0 })), true, "the sweeps' summary mark");
  assert.equal(causedByPage(skipped(sweep(), { event: "viewport", error: "not read" })), true, "an error on a mark that is not the sweeps'");
});

test("skipped structure sweeps are the box's when any sweep ended another way, a stop is missing, or there is no sweep", () => {
  const notAnswered = {
    "one prevStop differs": [sweep(), sweep("silent"), sweep()],
    "one nextStop differs": [sweep(), sweep("exhausted", "deadline"), sweep()],
    "no prevStop": [sweep(), { event: "sweep", nextStop: "exhausted" }],
    "no nextStop": [sweep(), { event: "sweep", prevStop: "exhausted" }],
    "browse mode never established": [sweep("browseModeNotEstablished", "browseModeNotEstablished")],
    "no sweep marks": [{ event: "pageState" }],
    "a later sweep threw": [sweep(), { event: "structural", error: "the screen reader did not answer" }],
    "exhausted on a mark that is not a sweep": [{ event: "other", prevStop: "exhausted", nextStop: "exhausted" }],
  };
  for (const [name, marks] of Object.entries(notAnswered)) assert.equal(causedByPage(skipped(...marks, selfCheck(null))), false, name);
});

test("sweeps NVDA answered prove nothing under another code, or with none", () => {
  for (const fault of ["read-only-blank", undefined]) assert.equal(causedByPage({ fault, diagnostics: [sweep(), sweep()] }), false, String(fault));
});

test("the last structureSelfCheck mark decides", () => {
  const held = selfCheck({ heading: 2, link: 3 });
  assert.equal(causedByPage(skipped(held, selfCheck(null))), false);
  assert.equal(causedByPage(skipped(selfCheck(null), held)), true);
});

test("a read-through of only `blank` lines is the box's: the worker throws it before it counts anything of the page (worker 0.30.0, A11-906)", () => {
  assert.equal(causedByPage({ fault: "read-only-blank", diagnostics: [{ event: "readOnlyBlank", transcript: 2 }] }), false);
});

test("an unknown code, no code, and a missing or malformed body are the box's", () => {
  for (const body of [{ fault: "page-unreachable" }, { fault: "low-memory" }, { fault: "page-typed-into" }, { fault: "new-code" }, { fault: null }, {}, null, undefined, "page-js-dialog", 500]) {
    assert.equal(causedByPage(body), false, JSON.stringify(body));
  }
  assert.equal(causedByPage({ fault: "structure-sweeps-skipped", diagnostics: "none" }), false);
  assert.equal(causedByPage(skipped(null, 7)), false);
});

test("a walk past its limit, a page not calmed, browse mode not proven, a page typed into, never answered, never drawn or not read may be the page's or the box's (A11-1071, A11-1255)", () => {
  for (const fault of ["focus-walk-deadline", "page-not-calmed", "browse-mode-not-proven", "page-typed-into", "page-never-answered", "page-never-drew", "page-not-read"]) {
    assert.equal(mayBeThePages({ fault }), true, fault);
    assert.equal(causedByPage({ fault }), false, fault);
  }
});

test("the page's own faults and the box's are not either's", () => {
  for (const fault of ["page-js-dialog", "structure-sweeps-skipped", "read-only-blank", "browser-lost", "hard-timeout", "foreign-window", undefined]) {
    assert.equal(mayBeThePages({ fault }), false, String(fault));
  }
  assert.equal(mayBeThePages(null), false);
});
