/** A11-668: a finished job carries its self-agreement in the manifest, `status` shows it, and `diff` prints the differing items. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { main, realDeps } from "./cli.ts";
import { localTransport } from "./cli.fixture.ts";
import { remote } from "./remote.ts";
import { renderView, selfAgreementLines, viewJob } from "./view.ts";
import { selfAgreementOf } from "./self-agreement.ts";
import { pass } from "./self-agreement.fixture.ts";
import { harness, PAGES } from "./runner.fixture.ts";
import type { CaptureResult } from "./runner.ts";
import type { JobView } from "./view.ts";

/** Pass 1 hears `visited` on a link of page a, and the walk of page b differs by browser UI; page c agrees. */
const heard = (body: Record<string, unknown>): CaptureResult => {
  const url = body.url as string;
  const first = !heardBefore.has(url);
  heardBefore.add(url);
  const links = url.endsWith("/a") ? [first ? "Home, link, visited" : "Home, link"] : ["Home, link"];
  const focusOrder = url.endsWith("/b") && first ? ["Home, link", "Address and search bar, search landmark, focused, edit"] : ["Home, link"];
  return { status: 200, json: { structure: { headings: ["h"], landmarks: [], formFields: [], graphics: [], links, lists: [] }, interaction: { focusOrder } } };
};
let heardBefore = new Set<string>();

const run = async (over: { passes?: number; cases?: undefined } = {}) => {
  heardBefore = new Set();
  const t = harness({ capture: async (_box, body) => heard(body) });
  const id = t.submit({ kind: "count", count: 2 }, { passes: over.passes ?? 2, pages: PAGES.slice(0, 3) });
  await t.drain();
  return { t, id };
};
const viewOf = (t: ReturnType<typeof harness>, id: string): JobView => JSON.parse(remote(["status", id], { store: t.store, now: () => Date.now() }).stdout);

test("a finished two-pass job gets selfAgreement in its manifest", async () => {
  const { t, id } = await run();
  const manifest = t.store.readManifest(id)!;
  const report = manifest.selfAgreement as { pagesCompared: number; channels: Record<string, { agreed: number; units: number }>; causes: { cause: string; word?: string }[] };
  assert.equal(report.pagesCompared, 3);
  assert.deepEqual(report.causes.map((c) => c.cause).sort(), ["browser-ui", "state-words"]);
  assert.deepEqual([report.channels.links!.agreed, report.channels.links!.units], [2, 3]);
  t.done();
});

test("a one-pass job gets null with its reason", async () => {
  const { t, id } = await run({ passes: 1 });
  const manifest = t.store.readManifest(id)!;
  assert.equal(manifest.selfAgreement, null);
  assert.match(manifest.selfAgreementReason as string, /one pass/);
  t.done();
});

test("status carries it and renderView prints overall, each channel and the top causes", async () => {
  const { t, id } = await run();
  const lines = renderView(viewOf(t, id));
  assert.match(lines.join("\n"), /self-agreement: \d+\.\d% overall \(\d+ of \d+ units\), 3 pages compared/);
  for (const channel of ["headings", "landmarks", "formFields", "graphics", "links", "lists", "focusOrder"]) assert.ok(lines.some((l) => l.startsWith(`  ${channel}:`)), channel);
  assert.ok(lines.some((l) => /^ {2}browser-ui in focusOrder: 1$/.test(l)));
  assert.ok(lines.some((l) => /^ {2}state-words \(visited\) in links: 1$/.test(l)));
  t.done();
});

test("a job that has not ended shows no self-agreement and says why", () => {
  const view = viewJob({ request: { version: 1, id: "fj-20261025T090000Z-000000", label: "A11-1", pages: ["p"], boxes: { kind: "ready" }, passes: 2, body: {}, freeze: null, submittedBy: "", submittedAt: "2026-10-25T09:00:00Z" }, state: null, cancelled: false, beat: null, now: 0 });
  assert.equal(view.selfAgreement, null);
  assert.match(renderView(view).join("\n"), /self-agreement: none \(the job has not ended\)/);
});

test("diff without --page lists the differing pages, worst first; with --page it shows the rows", async () => {
  const { t, id } = await run();
  const list = JSON.parse(remote(["diff", id], { store: t.store }).stdout);
  assert.deepEqual(list.differing.map((p: { page: string }) => p.page).sort(), [PAGES[0], PAGES[1]]);
  const page = JSON.parse(remote(["diff", id, "--page", PAGES[1]!], { store: t.store }).stdout);
  const [row] = page.channels.focusOrder.rows;
  assert.equal(page.channels.focusOrder.rows.length, 1);
  assert.deepEqual([row.pass1, row.pass2].sort(), ["Address and search bar, search landmark, focused, edit", null]);
  assert.equal(row.cause, "browser-ui");
  t.done();
});

test("diff refuses an unknown job, an unknown page and a job with one pass", async () => {
  const { t, id } = await run();
  assert.equal(remote(["diff", "fj-20200101T000000Z-000000"], { store: t.store }).code, 4);
  assert.match(remote(["diff", id, "--page", "https://nope.test/"], { store: t.store }).stderr, /no page/);
  const one = await run({ passes: 1 });
  assert.match(remote(["diff", one.id], { store: one.t.store }).stderr, /one pass/);
  t.done(); one.t.done();
});

const cli = async (t: ReturnType<typeof harness>, argv: string[]) => {
  let out = ""; let err = "";
  const code = await main(argv, { ...realDeps(), transport: localTransport(t.dir), out: (x) => { out += x; }, err: (x) => { err += x; } });
  return { code, out, err };
};

test("fleet job status prints the self-agreement lines, and --json carries the whole object", async () => {
  const { t, id } = await run();
  const text = await cli(t, ["job", "status", id]);
  assert.match(text.out, /self-agreement: \d+\.\d% overall/);
  const json = JSON.parse((await cli(t, ["job", "status", id, "--json"])).out);
  assert.equal(json.selfAgreement.pagesCompared, 3);
  t.done();
});

test("fleet job diff prints the differing pages, then one page side by side with its cause", async () => {
  const { t, id } = await run();
  const list = await cli(t, ["job", "diff", id]);
  assert.match(list.out, /3 pages compared, 2 differ/);
  const page = await cli(t, ["job", "diff", id, "--page", PAGES[1]!]);
  assert.equal(page.code, 0);
  assert.match(page.out, /pass 1 +\| pass 2 +\| cause/);
  assert.match(page.out, /Address and search bar, search landmark, focused, edit.*\| browser-ui/);
  assert.equal((await cli(t, ["job", "diff", "fj-20200101T000000Z-000000"])).code, 2);
  t.done();
});

test("selfAgreementLines prints the incomplete line and per-channel counts only when a channel-page is incomplete", () => {
  const none = selfAgreementOf([{ page: "p", passes: [pass({ links: ["a"] }), pass({ links: ["a"] })] }]);
  assert.equal(selfAgreementLines({ selfAgreement: none, selfAgreementReason: null }).some((l) => l.includes("incomplete")), false);
  const some = selfAgreementOf([{ page: "p", passes: [pass({ links: ["a", "b"], headings: ["h"] }, null, ["links"]), pass({ links: ["a"], headings: ["h"] })] }]);
  const lines = selfAgreementLines({ selfAgreement: some, selfAgreementReason: null });
  assert.ok(lines.includes("incomplete (rows not reached): 33.33% of units (1 units, 1 channels on 1 pages)"));
  assert.ok(lines.some((l) => l.startsWith("  links:") && l.endsWith(", 1 incomplete on 1 pages")));
});

/** Every page's pass 1 hears four links and pass 2 hears two, the sweep of pass 2 cut at its deadline; the two it did hear differ in the second. */
const cutSweep = async (): Promise<{ t: ReturnType<typeof harness>; id: string }> => {
  const seen = new Set<string>();
  const t = harness({ capture: async (_box, body) => {
    const url = body.url as string;
    const first = !seen.has(url);
    seen.add(url);
    const links = first ? ["a", "b", "c", "d"] : ["a", "x"];
    return { status: 200, json: { structure: { headings: [], landmarks: [], formFields: [], graphics: [], links, lists: [] }, interaction: { focusOrder: [] }, observed: { links: { complete: first } } } };
  } });
  const id = t.submit({ kind: "count", count: 2 }, { passes: 2, pages: PAGES.slice(0, 1) });
  await t.drain();
  return { t, id };
};

test("fleet job diff --page compares an incomplete channel over the rows both passes reached and lists the unreached rows apart", async () => {
  const { t, id } = await cutSweep();
  const reply = JSON.parse(remote(["diff", id, "--page", PAGES[0]!], { store: t.store, now: () => Date.now() }).stdout);
  const links = reply.channels.links;
  assert.deepEqual([links.agreed, links.units, links.incomplete], [1, 2, true]);
  assert.deepEqual(links.rows.map((r: { pass1: string; pass2: string }) => [r.pass1, r.pass2]), [["b", "x"]]);
  assert.deepEqual(links.unreached, { pass: 1, rows: ["c", "d"] });
  const text = (await cli(t, ["job", "diff", id, "--page", PAGES[0]!])).out;
  assert.match(text, /links \(incomplete: compared over the rows both passes reached\): 1 of 2 agree/);
  assert.match(text, /links unreached \(only pass 1 has them, not compared\): 2\n {2}c\n {2}d\n/);
  t.done();
});

test("fleet job diff lists the incomplete channels of a page apart from its differing units", async () => {
  const { t, id } = await cutSweep();
  const reply = JSON.parse(remote(["diff", id], { store: t.store, now: () => Date.now() }).stdout);
  assert.deepEqual(reply.differing.map((p: { differing: number; incomplete: string[] }) => [p.differing, p.incomplete]), [[1, ["links"]]]);
  assert.deepEqual(reply.incomplete, [{ page: PAGES[0], channels: ["links"] }]);
  const text = (await cli(t, ["job", "diff", id])).out;
  assert.match(text, /\(links 1\) \(incomplete: links\)/);
  t.done();
});
