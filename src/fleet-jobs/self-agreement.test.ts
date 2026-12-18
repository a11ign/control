import { test } from "node:test";
import assert from "node:assert/strict";
import { BROWSER_UI, compareChannel, isBrowserUi, matching, normaliseItem, passOf, selfAgreementOf } from "./self-agreement.ts";
import type { PassInput } from "./self-agreement.ts";
import { observedIncomplete, pass, record } from "./self-agreement.fixture.ts";

const focus = (a: string[], b: string[], stopA: string | null = null, stopB: string | null = null) =>
  compareChannel("focusOrder", pass({ focusOrder: a }, stopA), pass({ focusOrder: b }, stopB));
const causes = (c: ReturnType<typeof focus>) => c.causes.map((x) => `${x.cause}${x.word ? `:${x.word}` : ""}=${x.units}`).sort();

test("the matching is the longest order-preserving one", () => assert.equal(matching(["a", "b", "c", "d"], ["b", "x", "d", "a"]).length, 2));

test("agreement is the matching over the longer list, by hand", () => {
  const c = focus(["a", "b", "c", "d"], ["a", "c", "d", "e", "f"]);
  assert.deepEqual([c.agreed, c.units], [3, 5]);
});

const UI = [
  "Search tabs, button, focused, collapsed", "Page - Memory usage - 12.5 MB, tab, selected", "New Tab, button, focused, New tab (Ctrl plus T)",
  "Back, button, focused, Press to go back (Alt plus Left arrow)", "Refresh, button, focused, Refresh (Ctrl plus R)", "Refresh, button, focused, collapsed, Refresh this page, hold to see more options",
  "View site information, button, focused, Secure", "Address and search bar, search landmark, focused, edit", "App available. Install Example, button, focused",
  "Enter Reading mode (F 9), button, focused", "Add this page to favourites (Ctrl plus D), button, focused", "Control your music, videos and more, button, focused",
  "Favourites, button, focused, Favourites (Ctrl plus Shift plus O)", "Profile 1 Profile, button, focused", "Settings and more (Alt plus F), button, focused",
  "Chat, button, focused, Copilot (Ctrl plus Shift plus .)", "Copilot menu, button, focused",
];

test("each of the sixteen browser-UI patterns matches a stop of Edge's own", () => {
  assert.equal(BROWSER_UI.length, 16);
  for (const pattern of BROWSER_UI) assert.ok(UI.some((phrase) => pattern.test(phrase)), `${pattern} matches no sample`);
  for (const phrase of UI) assert.ok(isBrowserUi(phrase), phrase);
});

test("a page's own Back or Refresh button is not browser UI", () => {
  for (const phrase of ["Back, button", "Refresh, button, Refresh the list", "Back to top, link"]) assert.ok(!isBrowserUi(phrase), phrase);
});

test("a browser-UI stop is counted as browser-ui", () => assert.deepEqual(causes(focus(["Home, link", "Address and search bar, search landmark, focused, edit"], ["Home, link"])), ["browser-ui=1"]));
test("a walk at the cap is cap-walk, by the mark", () => assert.deepEqual(causes(focus(["a", "b"], ["a", "c"], "cap")), ["cap-walk=1"]));
test("a walk of 150 stops is cap-walk without a mark", () => {
  const long = Array.from({ length: 150 }, (_, i) => `s${i}`);
  assert.deepEqual(causes(focus(long, [...long.slice(0, 149), "z"])), ["cap-walk=1"]);
});
test("one empty walk is empty-walk for every stop of the other", () => assert.deepEqual(causes(focus([], ["a", "b", "c"])), ["empty-walk=3"]));
test("visited, off screen and selected are counted each as its own word", () => {
  const c = focus(["x, link, visited", "y, link", "z, tab"], ["x, link", "y, link, off screen", "z, tab, selected"]);
  assert.deepEqual(causes(c), ["state-words:off screen=1", "state-words:selected=1", "state-words:visited=1"]);
});
test("a number that rotates is numbers", () => assert.deepEqual(causes(focus(["Slide 1 of 5, button"], ["Slide 3 of 5, button"])), ["numbers=1"]));
test("the same items in another order are order-only", () => assert.deepEqual(causes(focus(["a", "b", "c"], ["c", "a", "b"])), ["order-only=1"]));
test("anything else is other", () => assert.deepEqual(causes(focus(["a", "b"], ["a", "q"])), ["other=1"]));

test("the causes add up to the differing units", () => {
  const c = focus(["a", "Copilot menu, button, focused", "b, visited", "n 1", "m", "z"], ["a", "b", "n 2", "z", "q", "r", "s"]);
  assert.equal(c.causes.reduce((n, x) => n + x.units, 0), c.units - c.agreed);
});

test("diff rows lay the passes side by side with their cause", () => {
  assert.deepEqual(focus(["a", "x, visited"], ["a", "x"]).rows, [{ pass1: "x, visited", pass2: "x", cause: "state-words" }]);
});

test("a page with one good pass goes to notCompared, with why", () => {
  const good = passOf(record({ headings: ["h"] }));
  const report = selfAgreementOf([{ page: "p", passes: [good, passOf(record({}, {}, 500))] }]);
  assert.equal(report.pagesCompared, 0);
  assert.match(report.notCompared[0]!.reason, /1 of 2 passes usable \(HTTP 500\)/);
});

test("a capture error or a missing structure is not comparable", () => {
  assert.equal(passOf(record({}, { error: "boom" })), "capture error");
  assert.equal(passOf({ status: 200, capture: {} }), "no structure");
  assert.equal(passOf(null), "no record");
});

test("a record whose channel is missing or malformed is not comparable, and the page is not compared", () => {
  const good = record({ links: ["a"] });
  const cases: [string, { status: number; capture: unknown }][] = [
    ["unreadable links", { status: 200, capture: { ...good.capture, structure: { ...good.capture.structure, links: "a" } } }],
    ["unreadable headings", { status: 200, capture: { ...good.capture, structure: { ...good.capture.structure, headings: [1] } } }],
    ["unreadable focusOrder", { status: 200, capture: { ...good.capture, interaction: {} } }],
  ];
  for (const [reason, bad] of cases) {
    assert.equal(passOf(bad), reason);
    const report = selfAgreementOf([{ page: "p", passes: [passOf(good), passOf(bad)] }]);
    assert.equal(report.pagesCompared, 0);
    assert.match(report.notCompared[0]!.reason, new RegExp(`1 of 2 passes usable \\(${reason}\\)`));
  }
});

test("the focusOrder mark's stop is read from the capture", () => {
  const p = passOf(record({ focusOrder: ["a"] }, { marks: [{ event: "focusOrder", stop: "cap" }] }));
  assert.equal(typeof p === "string" ? p : p.walkStop, "cap");
});

test("rates are per channel and overall, summed across pages", () => {
  const a = { page: "p1", passes: [pass({ headings: ["h1", "h2"], focusOrder: ["a", "b"] }), pass({ headings: ["h1", "h2"], focusOrder: ["a", "c"] })] };
  const b = { page: "p2", passes: [pass({ headings: ["h1", "h2"] }), pass({ headings: ["h1"] })] };
  const r = selfAgreementOf([a, b]);
  assert.deepEqual([r.channels.headings.agreed, r.channels.headings.units, r.channels.headings.rate], [3, 4, 0.75]);
  assert.deepEqual([r.channels.focusOrder.agreed, r.channels.focusOrder.units], [1, 2]);
  assert.deepEqual([r.overall.agreed, r.overall.units], [4, 6]);
  assert.equal(r.channels.links.rate, null);
  assert.equal(r.pagesCompared, 2);
  assert.equal(r.causes.reduce((n, c) => n + c.units, 0), 2);
  assert.equal(r.causes[0]!.units >= r.causes.at(-1)!.units, true);
});

test("normaliseItem removes U+FFFC with one adjacent comma separator, and keeps an item that becomes empty", () => {
  assert.equal(normaliseItem("Search Departments, edit, \uFFFC"), "Search Departments, edit");
  assert.equal(normaliseItem("\uFFFC, Home"), "Home");
  assert.equal(normaliseItem("a, \uFFFC, b"), "a, b");
  assert.equal(normaliseItem("\uFFFC"), "");
});

const usable = (value: ReturnType<typeof passOf>): PassInput => { assert.equal(typeof value, "object"); return value as PassInput; };

test("two passes that differ only by a trailing U+FFFC agree 100%", () => {
  const a = usable(passOf(record({ formFields: ["Search Departments, edit, \uFFFC"] })));
  const b = usable(passOf(record({ formFields: ["Search Departments, edit"] })));
  const r = selfAgreementOf([{ page: "p", passes: [a, b] }]);
  assert.deepEqual([r.channels.formFields.agreed, r.channels.formFields.units], [1, 1]);
  assert.equal(r.causes.length, 0);
});

test("passOf lists a channel as incomplete only for observed.<channel>.complete === false", () => {
  assert.deepEqual(usable(passOf(record({}, observedIncomplete("headings")))).incomplete, ["headings"]);
  assert.deepEqual(usable(passOf(record())).incomplete, []);
  assert.deepEqual(usable(passOf(record({}, { observed: { focusOrder: { asked: true }, links: { asked: false, why: "off" }, headings: { complete: true } } }))).incomplete, []);
});

test("an incomplete channel is compared over the rows both passes reached, and the rows one pass did not reach are reported as incomplete", () => {
  const a = pass({ links: ["a", "b", "c", "d"], headings: ["h"] });
  const b = pass({ links: ["a", "x"], headings: ["h"] }, null, ["links"]);
  const r = selfAgreementOf([{ page: "p", passes: [a, b] }]);
  assert.deepEqual([r.channels.links.agreed, r.channels.links.units], [1, 2]);
  assert.deepEqual([r.overall.agreed, r.overall.units], [2, 3]);
  assert.equal(r.causes.reduce((n, c) => n + c.units, 0), 1);
  assert.equal(r.incomplete.units, 2);
  assert.deepEqual(r.incomplete.channels.links, { units: 2, pages: 1 });
  assert.deepEqual(r.pages[0]!.incomplete, ["links"]);
  assert.deepEqual(r.incomplete.pages, [{ page: "p", channels: ["links"], units: 2 }]);
});

test("two passes cut at different points over the same rows agree, and only the unreached rows are incomplete", () => {
  const a = pass({ links: ["a", "b", "c", "d", "e"] }, null, ["links"]);
  const b = pass({ links: ["a", "b", "c"] }, null, ["links"]);
  const r = selfAgreementOf([{ page: "p", passes: [a, b] }]);
  assert.deepEqual([r.channels.links.agreed, r.channels.links.units], [3, 3]);
  assert.equal(r.incomplete.units, 2);
});

test("the incomplete share is unreached units over unreached plus counted units, and null with no units", () => {
  const a = pass({ links: ["a", "b", "c", "d"], headings: ["h", "i", "j", "k", "l", "m"] }, null, ["links"]);
  const r = selfAgreementOf([{ page: "p", passes: [a, pass({ links: ["a"], headings: ["h", "i", "j", "k", "l", "m"] })] }]);
  assert.equal(r.incomplete.share, 3 / 10);
  assert.equal(selfAgreementOf([]).incomplete.share, null);
});

test("a Tab walk at the cap is still cap-walk inside the figure, not incomplete", () => {
  const c = focus(["a", "b"], ["a", "c"], "cap", null);
  assert.deepEqual(causes(c), ["cap-walk=1"]);
  const r = selfAgreementOf([{ page: "p", passes: [pass({ focusOrder: ["a", "b"] }, "cap"), pass({ focusOrder: ["a", "c"] })] }]);
  assert.deepEqual([r.channels.focusOrder.units, r.incomplete.units], [2, 0]);
});

test("normaliseItem leaves an item with no U+FFFC exactly as it is, whitespace included", () => assert.equal(normaliseItem(" Home, link "), " Home, link "));
