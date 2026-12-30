// no-token: captureTimes -- `harness` gets `staticResolver` and an injected capture and health read; nothing reaches `resolveDispatch`, `captureTimes` or `gh`.
/** A11-1002: `--each-box` captures every page once on each of the job's boxes, and a capture never moves to another box. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { agreementOfFetch } from "./agreement-of-fetch.ts";
import { staticResolver } from "./fake-fleet.ts";
import { remote, submitRefusal } from "./remote.ts";
import type { SubmitPayload } from "./remote.ts";
import { main, realDeps } from "./cli.ts";
import { BOXES, harness, PAGES } from "./runner.fixture.ts";
import { Runner } from "./runner.ts";
import type { CaptureResult, RunnerDeps } from "./runner.ts";
import { captureCount, IDLE_STORE_VERSION } from "./types.ts";
import type { BoxRequest, JobRequest } from "./types.ts";
import { renderView } from "./view.ts";
import type { JobView } from "./view.ts";

const count = (n: number): BoxRequest => ({ kind: "count", count: n });
const ok: CaptureResult = { status: 200, json: { structure: { headings: ["h"], landmarks: [], formFields: [], graphics: [], links: [], lists: [] }, interaction: { focusOrder: [] } } };

async function run(boxes: BoxRequest, over: Partial<RunnerDeps> = {}, pages: string[] = PAGES.slice(0, 2)) {
  const asked: string[] = [];
  const t = harness({ ...over, capture: async (box, body) => {
    asked.push(`${box.name} ${(body.url as string).split("/").at(-1)}`);
    return over.capture ? over.capture(box, body) : ok;
  } });
  const id = t.submit(boxes, { version: IDLE_STORE_VERSION, eachBox: true, pages });
  await t.drain();
  const view = JSON.parse(remote(["status", id], { store: t.store }).stdout) as JobView;
  return { t, id, asked, state: t.state(id), view };
}
const pairs = (state: { captures: { page: string; box: string; pass: number; status: string }[] }) =>
  state.captures.map((c) => `${c.page.split("/").at(-1)} ${c.box} p${c.pass} ${c.status}`).sort();

/** Every page once on w2 and w4; w3's two are failed records that name it, and nothing of w3's was sent elsewhere. */
function assertW3Kept(r: Awaited<ReturnType<typeof run>>) {
  assert.equal(r.state.state, "done");
  // without the pass number: a box lost at the start is planned after the others
  assert.deepEqual(pairs(r.state).map((line) => line.replace(/ p\d/, "")), ["a w2 done", "a w3 failed", "a w4 done", "b w2 done", "b w3 failed", "b w4 done"]);
  for (const entry of r.state.captures.filter((c) => c.box === "w3")) {
    assert.match(entry.error!, /^w3 left the fleet: /);
    assert.equal(r.t.store.readRecord(r.id, entry.file)!.status, 0);
  }
  for (const box of ["w2", "w4"]) assert.deepEqual(r.asked.filter((line) => line.startsWith(box)).sort(), [`${box} a`, `${box} b`]);
}

test("2 pages on 3 boxes give 6 records, one for each page and box, and the same pass is the same box", async () => {
  const r = await run(count(3));
  assert.deepEqual(pairs(r.state), ["a w2 p1 done", "a w3 p2 done", "a w4 p3 done", "b w2 p1 done", "b w3 p2 done", "b w4 p3 done"]);
  assert.equal(new Set(r.state.captures.map((c) => c.file)).size, 6);
  assert.equal(r.asked.length, 6);
  r.t.done();
});

test("a box lost at the start keeps its pages", async () => {
  const resolver = staticResolver(BOXES);
  const r = await run(count(3), { boxes: { ...resolver, choose: async () => ({ chosen: { boxes: [BOXES[0]!, BOXES[2]!], dropped: [{ ...BOXES[1]!, reason: "did not come up when woken" }], short: false, notes: [] } }) } });
  assert.equal(r.state.captures.find((c) => c.box === "w3")!.error, "w3 left the fleet: did not come up when woken");
  assertW3Kept(r);
  r.t.done();
});

test("a box evicted mid-job keeps its pages", async () => {
  const r = await run(count(3), { evictAfter: 1, capture: async (box) => (box.name === "w3" ? { status: 500, json: { error: "NVDA would not start" } } : ok) });
  assert.deepEqual(pairs(r.state).filter((line) => line.includes("w3")), ["a w3 p2 failed", "b w3 p2 failed"]);
  assert.match(r.state.captures.filter((c) => c.box === "w3")[1]!.error!, /^w3 left the fleet: 1 captures in a row failed on it/);
  assert.equal(r.asked.filter((line) => line.startsWith("w3")).length, 1);
  assert.equal(r.asked.length, 5);
  r.t.done();
});

for (const [what, answer] of [
  ["answers 429", { status: 429, json: { error: "a capture is already in progress" } }],
  ["has a foreign window in front", { status: 500, json: { error: "Restore pages is in front", fault: "foreign-window" } }],
] as const) {
  test(`a box that ${what} keeps its pages`, async () => {
    const r = await run(count(3), { capture: async (box) => (box.name === "w3" ? answer : ok) });
    assert.deepEqual(r.state.captures.filter((c) => c.box !== "w3").map((c) => c.status), ["done", "done", "done", "done"]);
    assert.deepEqual(r.state.captures.filter((c) => c.box === "w3").map((c) => c.status), ["failed", "failed"]);
    assert.ok(r.state.captures.every((c) => (c.bounces ?? []).every((b) => b.box === "w3")));
    assert.equal(r.asked.length - r.asked.filter((line) => line.startsWith("w3")).length, 4, "w2 and w4 captured only their own");
    r.t.done();
  });
}

test("a box that left the inventory over a restart keeps its pages", async () => {
  const t = harness();
  const first: Runner = new Runner({ ...t.deps, capture: async () => { void first.stop(); return ok; } });
  const id = t.submit(count(3), { version: IDLE_STORE_VERSION, eachBox: true, pages: PAGES.slice(0, 2) });
  await t.drain(first);
  await t.drain(new Runner({ ...t.deps, boxes: staticResolver([BOXES[0]!, BOXES[2]!]), capture: async () => ok }));
  assert.deepEqual(pairs(t.state(id)), ["a w2 p1 done", "a w3 p2 done", "a w4 p3 done", "b w2 p1 done", "b w3 p2 failed", "b w4 p3 done"]);
  t.done();
});

test("a box that has finished is not taken back for another's pages", async () => {
  let released: () => void = () => {};
  const w2Done = new Promise<void>((resolve) => { released = resolve; });
  let w2 = 0;
  const r = await run(count(2), { evictAfter: 1, capture: async (box) => {
    if (box.name === "w2") { if (++w2 === 2) setTimeout(released, 5); return ok; }
    await w2Done;
    return { status: 500, json: { error: "boom" } };
  } });
  assert.deepEqual(pairs(r.state), ["a w2 p1 done", "a w3 p2 failed", "b w2 p1 done", "b w3 p2 failed"]);
  assert.equal(w2, 2);
  r.t.done();
});

test("status, --json, and the manifest say each box", async () => {
  const r = await run(count(3), {}, PAGES.slice(0, 1));
  assert.deepEqual(r.view.eachBox, { boxes: 3 });
  assert.match(renderView(r.view).join("\n"), /captures: 3 of 3 done, 0 left {2}\(1 page on each of 3 boxes\)/);
  assert.equal(r.t.store.readManifest(r.id)!.eachBox, true);
  const plain = r.t.submit(count(2));
  await r.t.drain();
  assert.ok(!("eachBox" in r.t.store.readManifest(plain)!));
  assert.equal((JSON.parse(remote(["status", plain], { store: r.t.store }).stdout) as JobView).eachBox, null);
  r.t.done();
});

test("a queued job counts pages times the boxes asked for, and pages alone for `ready`", () => {
  const request = { pages: PAGES.slice(0, 2), passes: 1, eachBox: true as const };
  assert.equal(captureCount({ ...request, boxes: count(3) }), 6);
  assert.equal(captureCount({ ...request, boxes: { kind: "named", names: ["w2", "w3"] } }), 4);
  assert.equal(captureCount({ ...request, boxes: { kind: "ready" } }), 2);
});

test("a queued job's status says how many boxes each page is asked of", () => {
  const t = harness();
  const shape = (boxes: BoxRequest) => {
    const id = t.submit(boxes, { version: IDLE_STORE_VERSION, eachBox: true, pages: PAGES.slice(0, 2) });
    return renderView(JSON.parse(remote(["status", id], { store: t.store }).stdout) as JobView).find((line) => line.startsWith("captures:"));
  };
  assert.equal(shape(count(3)), "captures: 0 of 6 done, 6 left  (2 pages on each of 3 boxes)");
  assert.equal(shape({ kind: "ready" }), "captures: 0 of 2 done, 2 left  (2 pages on each ready box)");
  t.done();
});

test("an each-box job on 2 boxes gets a self-agreement report, and `diff` and `agreement` work on it", async () => {
  const r = await run(count(2));
  const manifest = r.t.store.readManifest(r.id)!;
  assert.equal((manifest.selfAgreement as { pagesCompared: number }).pagesCompared, 2);
  assert.equal((JSON.parse(remote(["diff", r.id], { store: r.t.store }).stdout) as { pagesCompared: number }).pagesCompared, 2);
  assert.equal(agreementOfFetch({ dir: r.t.store.resultsDir(r.id) }).pagesCompared, 2);
  r.t.done();
});

test("an each-box job on 1 box says there is nothing to compare", async () => {
  const r = await run(count(1));
  assert.equal(r.view.selfAgreement, null);
  assert.equal(r.view.selfAgreementReason, "the job has one pass, so there is nothing to compare");
  r.t.done();
});

const payload = (over: Partial<SubmitPayload>): SubmitPayload =>
  ({ label: "A11-1002", pages: ["https://x.test/a"], boxes: count(3), passes: 1, body: {}, freeze: null, submittedBy: "t@h", ...over });

test("the control-plane half refuses --each-box with passes or cases", () => {
  const refusal = (over: Partial<SubmitPayload>) => submitRefusal(payload(over), { now: 0, known: null });
  assert.equal(refusal({ eachBox: true }), null);
  assert.equal(refusal({ eachBox: true, idleBefore: 0 }), "--idle-before is a whole number of minutes, from 1 to 60");
  assert.equal(refusal({ eachBox: true, passes: 2 }), "--each-box cannot be used with --passes: the boxes are the passes");
  assert.equal(refusal({ eachBox: true, pages: [], cases: [{ id: "c", url: "https://x.test/a", body: {} }] }), "--each-box cannot be used with --cases: a group of cases is held to one box");
  assert.equal(refusal({ eachBox: "yes" as unknown as true }), "eachBox is true or absent");
  assert.equal(refusal({ eachBox: true, boxes: { kind: "named", names: ["w2", "w3"] }, everyBox: true }), null);
});

test("the CLI refuses --each-box with --passes, even one, or with --cases, and names what it sends", async () => {
  const submit = async (...args: string[]) => {
    let err = "";
    const code = await main(["capture", "submit", "--boxes", "3", "--label", "A11-1002", ...args], {
      ...realDeps(), askPage: async () => null, transport: () => ({ file: "echo", args: ['{"id":"fj-20261025T100000Z-000000"}'] }), out: () => {}, err: (text) => { err += text; } });
    return { code, err };
  };
  assert.deepEqual(await submit("--each-box", "--passes", "1", "--pages", "https://x.test/a"), { code: 2, err: "--each-box cannot be used with --passes: the boxes are the passes\n" });
  assert.deepEqual(await submit("--each-box", "--cases", "c.json"), { code: 2, err: "--each-box cannot be used with --cases: a group of cases is held to one box\n" });
  const sent = await submit("--each-box", "--pages", "https://x.test/a");
  assert.equal(sent.code, 0);
  assert.match(sent.err, /submitted 1 pages on each box as/);
});

test("with and without the options, the boxes are chosen with the same arguments, so an option wakes none", async () => {
  const calls: unknown[] = [];
  const resolver = staticResolver(BOXES);
  const t = harness({ sleep: async () => {}, now: (() => { let now = 0; return () => (now += 10_000); })(),
    boxes: { ...resolver, choose: async (...args) => { calls.push([args[0], [...args[1]], args[2]]); return resolver.choose(...args); } } });
  const ids: string[] = [];
  for (const over of [{}, { eachBox: true as const, idleBefore: 1, version: IDLE_STORE_VERSION }] as Partial<JobRequest>[]) {
    ids.push(t.submit(count(2), over));
    await t.drain();
  }
  assert.deepEqual(ids.map((id) => t.state(id).state), ["done", "done"]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  t.done();
});

test("a count that gets fewer boxes says how many it got", async () => {
  const r = await run(count(5), {}, PAGES.slice(0, 1));
  assert.deepEqual(r.view.eachBox, { boxes: 3 });
  r.t.done();
});

/** A state as a killed service leaves it: w3 dropped from the job while its capture was still in flight. */
async function killedWithCaptureOnDroppedBox(over: Partial<JobRequest>) {
  const t = harness();
  const id = t.submit(count(3), { pages: PAGES.slice(0, 3), ...over });
  const first: Runner = new Runner({ ...t.deps, capture: async () => { void first.stop(); return ok; } });
  await t.drain(first);
  const state = t.state(id);
  const inFlight = state.captures.find((c) => c.box === "w3")!;
  Object.assign(inFlight, { status: "dispatched", startedAt: new Date().toISOString() });
  delete inFlight.finishedAt;
  state.dropped.push({ box: "w3", reason: "it drifted" });
  t.store.writeState(id, state);
  await t.drain(new Runner(t.deps));
  return { t, id, state: t.state(id) };
}

test("a capture still in flight on a dropped box when the service was killed is a failed record, not left pending", async () => {
  const { t, state } = await killedWithCaptureOnDroppedBox({ version: IDLE_STORE_VERSION, eachBox: true });
  assert.equal(state.state, "done");
  assert.ok(state.captures.some((c) => c.box === "w3" && c.status === "failed"));
  assert.ok(state.captures.every((c) => c.status === "done" || (c.box === "w3" && c.error === "w3 left the fleet: it drifted")));
  t.done();
});

test("the same on a job of pages moves the page to a box that is left", async () => {
  const { t, state } = await killedWithCaptureOnDroppedBox({});
  assert.ok(state.captures.every((c) => c.status === "done" && c.box !== "w3"));
  t.done();
});
