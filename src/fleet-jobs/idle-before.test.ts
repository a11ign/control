// no-token: captureTimes -- `harness` gets `staticResolver` and an injected capture and health read; nothing reaches `resolveDispatch`, `captureTimes` or `gh`.
/** A11-1002: `--idle-before` leases the boxes, sends them nothing for that long, and then captures. A real store and ledger, with the clock and the sleep handed in. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { signalsOf } from "../fleet-leases/booking.ts";
import { main, realDeps } from "./cli.ts";
import { staticResolver } from "./fake-fleet.ts";
import type { Deps } from "./cli.ts";
import { captureSent, idleFrom, idlingOf, waitOutIdle } from "./idle.ts";
import { queueViewOf } from "./queue-view.ts";
import { remote, submitRefusal } from "./remote.ts";
import type { SubmitPayload } from "./remote.ts";
import { Runner } from "./runner.ts";
import { BOXES, harness, PAGES, tick } from "./runner.fixture.ts";
import { JobStore, writeJsonAtomic } from "./store.ts";
import { IDLE_STORE_VERSION } from "./types.ts";
import type { BoxRequest, CaptureEntry, JobRequest, JobStateFile } from "./types.ts";
import type { Trial } from "./trial.ts";
import { renderView } from "./view.ts";
import type { JobView } from "./view.ts";

const T0 = Date.UTC(2026, 9, 25, 10, 0, 0);
const MIN = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const named = (...names: string[]): BoxRequest => ({ kind: "named", names });

type Hook = (now: number) => void | Promise<void>;

/** A harness whose time moves only when the runner sleeps. Each sleep also ticks the service, as the real timer does, so leases are renewed. */
function idleHarness() {
  const clock = { now: T0 };
  const sent: { what: "capture" | "health"; box: string; at: number }[] = [];
  const hooks: { at: number; run: Hook }[] = [];
  const t = harness({
    now: () => clock.now,
    busyPollMs: 5_000,
    renewEveryMs: 30_000,
    sleep: async (ms) => {
      clock.now += ms;
      for (const hook of hooks.filter((h) => h.at <= clock.now)) { hooks.splice(hooks.indexOf(hook), 1); await hook.run(clock.now); }
      await current.tick();
      await tick();
    },
    capture: async (box, body) => { sent.push({ what: "capture", box: box.name, at: clock.now }); return { status: 200, json: { transcript: [body.url] } }; },
    health: async (box) => { sent.push({ what: "health", box: box.name, at: clock.now }); return { busy: false, code: "c", environment: {}, policy: {} }; },
  });
  let current = t.runner;
  const submit = (boxes: BoxRequest = named("w2", "w3"), over: Partial<JobRequest> = {}) =>
    t.submit(boxes, { version: IDLE_STORE_VERSION, idleBefore: 10, pages: PAGES.slice(0, 2), ...over });
  return {
    ...t, clock, sent, submit,
    at: (ms: number, run: Hook) => hooks.push({ at: ms, run }),
    captures: () => sent.filter((s) => s.what === "capture"),
    /** A service started again on the same store and ledger, or one with some dependencies changed: the sleeps tick this one from now on. */
    restart: (over: Partial<typeof t.deps> = {}) => { current = new Runner({ ...t.deps, ...over }); return current; },
    view: (id: string): JobView => JSON.parse(remote(["status", id], { store: t.store, now: () => clock.now }).stdout) as JobView,
  };
}

test("the order is lease, idle, capture: the boxes are held when the idle begins and nothing is sent to them until it ends", async () => {
  const t = idleHarness();
  const id = t.submit();
  let heldAtStart: Record<string, string[]> = {};
  t.at(T0, () => { heldAtStart = t.ledger.held(); });
  await t.drain();
  const until = T0 + 10 * MIN;
  assert.deepEqual(heldAtStart, { w2: [`fleet-jobs:${id}`], w3: [`fleet-jobs:${id}`] });
  assert.deepEqual(t.state(id).idle, idleFrom(10, T0));
  assert.deepEqual(t.sent.filter((s) => s.at > T0 && s.at < until), [], "no capture and no /health during the idle");
  assert.deepEqual(t.sent.filter((s) => s.at === T0).map((s) => s.what), ["health", "health"], "each box is read once, before the idle");
  assert.deepEqual(t.captures().map((s) => s.at), [until, until]);
  assert.equal(t.state(id).state, "done");
  t.done();
});

test("`from` is taken after the /health reads have ended", async () => {
  const t = idleHarness();
  const slow = t.restart({ health: async () => { t.clock.now += 1_000; return { busy: false, environment: {} }; } });
  const id = t.submit();
  t.at(T0, () => { void slow.stop(); });
  await t.drain(slow);
  assert.equal(t.state(id).idle!.from, iso(T0 + 2_000));
  t.done();
});

test("cancelled while idling: nothing is sent, the job ends cancelled, its lease is released and the job waiting for the boxes starts", async () => {
  const t = idleHarness();
  const first = t.submit(named("w2"));
  const second = t.submit(named("w2"), { idleBefore: undefined, pages: PAGES.slice(0, 1) });
  t.at(T0 + 3 * MIN, () => t.store.markCancelled(first, iso(t.clock.now)));
  await t.drain();
  assert.equal(t.state(first).state, "cancelled");
  assert.ok(t.clock.now <= T0 + 3 * MIN + 5_000, "it did not wait the idle out");
  assert.equal(t.ledger.leaseOf(first), null);
  await t.drain();
  assert.equal(t.state(second).state, "done");
  assert.equal(t.captures().length, 1, "only the second job's capture");
  t.done();
});

test("during the idle the lease is renewed past its grace, a second job stays queued and auto-off reads the box as leased", async () => {
  const t = idleHarness();
  const first = t.submit(named("w2"));
  const second = t.submit(named("w2"), { idleBefore: undefined });
  let seen: { lease: boolean; queued: boolean; autoOff: boolean } | null = null;
  t.at(T0 + 9 * MIN, () => {
    seen = { lease: t.ledger.leaseOf(first) !== null, queued: t.store.readState(second) === null, autoOff: signalsOf(t.ledger).leasePending("w2") };
  });
  await t.drain();
  assert.deepEqual(seen, { lease: true, queued: true, autoOff: true });
  assert.equal(t.state(first).idle!.from, iso(T0), "the lease never lapsed, so the idle started once");
  t.done();
});

test("a restart half-way keeps `until`, and a graceful stop ends promptly and leaves the job running", async () => {
  const t = idleHarness();
  const id = t.submit();
  t.at(T0 + 5 * MIN, () => { void t.runner.stop(); });
  await t.drain();
  assert.equal(t.state(id).state, "running");
  assert.ok(t.clock.now <= T0 + 5 * MIN + 5_000);
  assert.equal(t.captures().length, 0);
  await t.drain(t.restart());
  assert.deepEqual(t.state(id).idle, idleFrom(10, T0));
  assert.deepEqual(t.captures().map((s) => s.at), [T0 + 10 * MIN, T0 + 10 * MIN]);
  t.done();
});

/** Start an idle job and stop the service `after` into the idle. */
async function stopped(after: number) {
  const t = idleHarness();
  const id = t.submit();
  t.at(T0 + after, () => { void t.runner.stop(); });
  await t.drain();
  return { t, id };
}

test("a restart after `until`, with the lease still held, captures at once", async () => {
  const { t, id } = await stopped(9 * MIN);
  t.clock.now = T0 + 11 * MIN;
  await t.drain(t.restart());
  assert.deepEqual(t.captures().map((s) => s.at), [T0 + 11 * MIN, T0 + 11 * MIN]);
  assert.deepEqual(t.state(id).idle, idleFrom(10, T0));
  t.done();
});

test("a lease that lapsed before any capture was sent starts the idle again at a restart, with a note", async () => {
  const { t, id } = await stopped(2 * MIN);
  t.clock.now = T0 + 20 * MIN;
  await t.drain(t.restart());
  assert.deepEqual(t.state(id).idle, idleFrom(10, T0 + 20 * MIN));
  assert.ok(t.state(id).notes.includes(`the lease lapsed before a capture was sent, so the idle started again at ${iso(T0 + 20 * MIN)}`));
  assert.deepEqual(t.captures().map((s) => s.at), [T0 + 30 * MIN, T0 + 30 * MIN]);
  t.done();
});

test("a lapsed lease whose box another job holds fails the job, and nothing is sent", async () => {
  const { t, id } = await stopped(2 * MIN);
  t.clock.now = T0 + 20 * MIN;
  t.ledger.tryTake({ id: "other", holder: "other-job", kind: "maintain", label: "x", boxes: ["w2"] });
  const before = t.sent.length;
  await t.drain(t.restart());
  assert.equal(t.state(id).state, "failed");
  assert.equal(t.state(id).reason, "could not resume: w2 is held by other-job");
  assert.equal(t.sent.length, before);
  t.done();
});

for (const [how, lapse] of [
  ["noticed by the service's tick", (t: ReturnType<typeof idleHarness>) => { t.clock.now += 6 * MIN; }],
  ["noticed by the idle itself", (t: ReturnType<typeof idleHarness>) => { t.ledger.releaseAll(t.store.list()[0]!); }],
] as const) {
  test(`a lease that lapses under a live service, ${how}, starts the idle again`, async () => {
    const t = idleHarness();
    const id = t.submit();
    t.at(T0 + 4 * MIN, () => lapse(t));
    await t.drain();
    const { from, until } = t.state(id).idle!;
    assert.ok(Date.parse(from) >= T0 + 4 * MIN);
    assert.equal(Date.parse(until) - Date.parse(from), 10 * MIN);
    assert.ok(t.state(id).notes.some((note) => note.startsWith("the lease lapsed before a capture was sent")));
    assert.ok(t.captures().every((s) => s.at >= Date.parse(until)));
    assert.equal(t.state(id).state, "done");
    t.done();
  });
}

test("a lease lost to another job under a live service fails the job, and nothing is captured", async () => {
  const t = idleHarness();
  const id = t.submit();
  t.at(T0 + 4 * MIN, () => {
    t.ledger.releaseAll(id);
    t.ledger.tryTake({ id: "other", holder: "other-job", kind: "maintain", label: "x", boxes: ["w2"] });
  });
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.equal(t.state(id).reason, "could not resume: w2 is held by other-job");
  assert.equal(t.captures().length, 0);
  t.done();
});

test("with a capture already sent, a lapsed lease does not bring a second idle", async () => {
  const t = idleHarness();
  const id = t.submit(named("w2"), { pages: PAGES.slice(0, 2) });
  const first: Runner = t.restart({ capture: async (box, body) => { void first.stop(); return t.deps.capture(box, body); } });
  await t.drain(first);
  assert.equal(t.captures().length, 1);
  const resumedAt = t.clock.now + 20 * MIN;
  t.clock.now = resumedAt;
  await t.drain(t.restart());
  assert.deepEqual(t.state(id).idle, idleFrom(10, T0));
  assert.equal(t.captures()[1]!.at, resumedAt);
  t.done();
});

test("a box with no capture to do is let go before the idle", async () => {
  const t = idleHarness();
  const id = t.submit(named("w2", "w3"));
  let held: string[] = [];
  t.at(T0 + MIN, () => { held = Object.keys(t.ledger.held()); });
  await t.drain();
  assert.deepEqual(held, ["w2", "w3"], "positive control: two pages keep both boxes");
  const one = t.submit(named("w2", "w3"), { pages: PAGES.slice(0, 1) });
  t.at(t.clock.now + MIN, () => { held = Object.keys(t.ledger.held()); });
  await t.drain();
  assert.deepEqual(held, ["w2"]);
  assert.equal(t.state(one).state, "done");
  assert.equal(t.state(id).state, "done");
  t.done();
});

test("status says the boxes are idling and until when; after it, and for a job without it, it does not", async () => {
  const t = idleHarness();
  const id = t.submit(named("w2", "w3"), { pages: PAGES.slice(0, 2) });
  let view: JobView | null = null;
  t.at(T0 + MIN, () => { view = t.view(id); });
  await t.drain();
  const seen = view as unknown as JobView;
  assert.deepEqual(seen.idle, { boxes: ["w2", "w3"], ...idleFrom(10, T0) });
  assert.ok(renderView(seen).includes(`idling: w2, w3 until ${iso(T0 + 10 * MIN)} (10 min; nothing is sent to them)`));
  assert.equal(t.view(id).idle, null);
  const plain = t.submit(named("w2"), { idleBefore: undefined, version: 1 });
  await t.drain();
  assert.equal(t.view(plain).idle, null);
  assert.ok(!renderView(t.view(plain)).some((line) => line.startsWith("idling")));
  t.done();
});

test("an idle whose time has passed, or with a capture sent, is not shown as idling", async () => {
  const { t, id } = await stopped(2 * MIN);
  assert.notEqual(t.view(id).idle, null);
  t.clock.now = T0 + 10 * MIN;
  assert.equal(t.view(id).idle, null);
  t.done();
});

test("the manifest keeps the idle, and has no such field for a job without one", async () => {
  const t = idleHarness();
  const id = t.submit();
  const plain = t.submit(named("w4"), { idleBefore: undefined, version: 1 });
  await t.drain();
  await t.drain();
  assert.deepEqual(t.store.readManifest(id)!.idle, idleFrom(10, T0));
  assert.ok(!("idle" in t.store.readManifest(plain)!) && !("eachBox" in t.store.readManifest(plain)!));
  t.done();
});

test("a queued job's length counts its idle minutes", async () => {
  const t = idleHarness();
  await t.drain();
  const done = t.submit(named("w2"), { idleBefore: undefined });
  await t.drain();
  assert.equal(t.state(done).state, "done");
  writeJsonAtomic(`${t.dir}/${done}/state.json`, { ...t.state(done), captures: t.state(done).captures.map((c) => ({ ...c, startedAt: iso(T0), finishedAt: iso(T0 + MIN) })) });
  const startOfSecond = (idleBefore: number | undefined) => {
    const ahead = t.submit(named("w3"), { idleBefore });
    const behind = t.submit(named("w3"), { idleBefore: undefined });
    for (const id of [ahead, behind]) t.ledger.enqueue({ id, holder: `fleet-jobs:${id}`, kind: "capture", label: "x", want: { named: ["w3"] }, enqueuedAt: Date.parse(t.store.readRequest(id)!.ok ? (t.store.readRequest(id) as { value: JobRequest }).value.submittedAt : "") });
    const start = Date.parse(queueViewOf({ ledger: t.ledger, store: t.store, now: T0, fleet: ["w3"] }, behind)!.estimatedStart!);
    t.ledger.releaseAll(ahead);
    t.ledger.releaseAll(behind);
    return start;
  };
  assert.equal(startOfSecond(10) - startOfSecond(undefined), 10 * MIN);
  t.done();
});

const payload = (over: Partial<SubmitPayload> = {}): SubmitPayload =>
  ({ label: "A11-1002", pages: ["https://x.test/a"], boxes: { kind: "count", count: 3 }, passes: 1, body: {}, freeze: null, submittedBy: "t@h", ...over });

test("the control-plane half refuses minutes that are not a whole number from 1 to 60", () => {
  const refusal = (idleBefore: unknown) => submitRefusal(payload({ idleBefore: idleBefore as number }), { now: T0, known: null });
  for (const bad of [0, 61, 1.5, "10", -1, null]) assert.equal(refusal(bad), "--idle-before is a whole number of minutes, from 1 to 60", JSON.stringify(bad));
  for (const good of [1, 60]) assert.equal(refusal(good), null);
});

/** The CLI against a transport that keeps what it was sent on stdin. */
async function cliSubmit(...args: string[]) {
  const stdin = join(mkdtempSync(join(tmpdir(), "fleet-cli-")), "stdin.json");
  let err = "";
  const deps: Deps = { ...realDeps(), askPage: async () => null, out: () => {}, err: (text) => { err += text; }, readFile: () => JSON.stringify({ cases: [{ id: "c", url: "https://x.test/a", body: {} }] }),
    transport: ([command]) => ({ file: "sh", args: ["-c", '[ "$1" != submit ] || cat > "$0"; echo \'{"id":"fj-20261025T100000Z-000000"}\'', stdin, command!] }) };
  const code = await main(["capture", "submit", "--boxes", "3", "--label", "A11-1002", ...args], deps);
  const sent = existsSync(stdin) ? JSON.parse(readFileSync(stdin, "utf8")) as SubmitPayload : null;
  rmSync(dirname(stdin), { recursive: true, force: true });
  return { code, err, payload: sent };
}

test("the CLI sends the minutes, and refuses what is not a whole number from 1 to 60", async () => {
  const ok = await cliSubmit("--pages", "https://x.test/a", "--idle-before", "10");
  assert.equal(ok.code, 0, ok.err);
  assert.equal(ok.payload!.idleBefore, 10);
  assert.match(ok.err, /submitted 1 pages x 1 pass after 10 min idle as/);
  const cases = await cliSubmit("--cases", "cases.json", "--idle-before", "5");
  assert.equal(cases.payload!.idleBefore, 5);
  for (const bad of ["0", "61", "1.5", "ten", "", "1e1"]) {
    const refused = await cliSubmit("--pages", "https://x.test/a", "--idle-before", bad);
    assert.equal(refused.code, 2, bad);
    assert.equal(refused.payload, null);
    assert.equal(refused.err, "--idle-before is a whole number of minutes, from 1 to 60\n");
  }
});

/** What `submit` writes for this payload. */
function written(over: Partial<SubmitPayload>) {
  const t = harness();
  writeJsonAtomic(t.store.servicePath(), { pid: 1, commit: "c", startedAt: iso(T0), heartbeatAt: iso(T0) });
  const result = remote(["submit"], { store: t.store, now: () => T0, stdin: () => JSON.stringify(payload(over)) });
  assert.equal(result.code, 0, result.stderr);
  const { id } = JSON.parse(result.stdout) as { id: string };
  return { t, id, request: (t.store.readRequest(id) as { value: JobRequest }).value };
}

test("a request with either option is store version 4, which a service that reads 1 to 3 fails by name without capturing", async () => {
  assert.equal(written({}).request.version, 1);
  assert.equal(written({ eachBox: true }).request.version, 4);
  const { t, id, request } = written({ idleBefore: 10 });
  assert.equal(request.version, 4);
  const old = new Runner({ ...t.deps, store: new JobStore(t.dir, { accepts: [1, 2, 3] }) });
  await t.drain(old);
  assert.equal(t.state(id).state, "failed");
  assert.equal(t.state(id).reason, "request.json is store version 4, and this service reads version 1, 2 and 3");
  assert.equal(t.asked.length, 0);
  t.done();
});

test("a case skipped by `skipWhen` was not sent to its box, so the other cases still wait the idle out", async () => {
  const t = idleHarness();
  const cases = ["one", "two"].map((id) => ({ id, url: `https://x.test/${id}`, body: {} }));
  const id = t.submit(named("w2", "w3"), { pages: [], cases, groups: { one: {}, two: { skipWhen: { environment: { absent: null } } } } });
  t.at(T0 + 2 * MIN, () => { void t.runner.stop(); });
  await t.drain();
  // Over the restart the box of the skippable case has left the inventory: its group is skipped by what was read of it, and no capture is sent.
  await t.drain(t.restart({ boxes: staticResolver([BOXES[0]!]) }));
  assert.deepEqual(t.state(id).captures.map((c) => c.status).sort(), ["done", "skipped"], "positive control: one case was skipped");
  assert.deepEqual(t.captures().map((s) => s.at), [T0 + 10 * MIN]);
  t.done();
});

const entry = (box: string, over: Partial<CaptureEntry> = {}): CaptureEntry => ({ page: "p", pass: 1, file: "f", box, status: "pending", ...over });

test("a capture that was bounced back, or is re-captured after a restart, counts as sent although it has no start now", () => {
  assert.equal(captureSent([entry("w2")]), false);
  assert.equal(captureSent([entry("w2", { bounces: [{ box: "w2", at: iso(T0), reason: "refused" }] })]), true);
  assert.equal(captureSent([entry("w2", { note: "re-captured after a service restart" })]), true);
});

test("only a running job with a box still to capture, and nothing sent, is idling", () => {
  const state = (over: Partial<JobStateFile>): JobStateFile => ({ version: 4, state: "running", boxes: ["w2", "w3"], readings: {}, dropped: [], notes: [], startedAt: iso(T0),
    captures: [entry("w2"), entry("w3", { status: "failed" })], idle: idleFrom(10, T0), ...over });
  assert.deepEqual(idlingOf(state({}), T0)!.boxes, ["w2"], "a box that has left has nothing pending");
  assert.equal(idlingOf(state({ state: "cancelled" }), T0), null);
  assert.equal(idlingOf(state({ captures: [entry("w2", { bounces: [] })] }), T0), null);
  assert.equal(idlingOf(state({ captures: [entry("w2", { status: "failed" })] }), T0), null);
});

test("the idle does not end while the lease cannot be told, and its last sleep is no longer than the time left", async () => {
  let now = T0;
  const slept: number[] = [];
  let unknown = 2;
  const lost = await waitOutIdle({ window: () => ({ minutes: 1, from: iso(T0), until: iso(T0 + 12_000) }), holding: () => (now >= T0 + 12_000 && unknown-- > 0 ? {} : null),
    now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; }, stopped: () => false, pollMs: 5_000 });
  assert.equal(lost, null);
  assert.deepEqual(slept, [5_000, 5_000, 2_000, 5_000, 5_000]);
});

test("a ledger that is busy when the idle would end holds the captures back until it can be read", async () => {
  const t = idleHarness();
  const id = t.submit();
  const claims = { ...t.deps.claims, holds: (job: string) => {
    if (t.clock.now >= T0 + 10 * MIN && t.clock.now < T0 + 11 * MIN) throw new Error("busy");
    return t.deps.claims.holds(job);
  } };
  await t.drain(t.restart({ claims }));
  assert.deepEqual(t.captures().map((s) => s.at), [T0 + 11 * MIN, T0 + 11 * MIN]);
  assert.equal(t.state(id).state, "done");
  t.done();
});

test("a restart during the idle that finds no box left ends the job at once", async () => {
  const { t, id } = await stopped(2 * MIN);
  const before = t.clock.now;
  await t.drain(t.restart({ boxes: staticResolver([]) }));
  assert.equal(t.clock.now, before);
  assert.equal(t.state(id).state, "failed");
  t.done();
});

test("a queued trial job reads no /health from a box that another job is idling", async () => {
  const t = idleHarness();
  t.submit(named("w2"), { pages: PAGES.slice(0, 1) });
  const trial: Trial = { layer: "nvda-worker", package: "@a11ign/screenreader-worker", version: "0.19.0", code: "other" };
  t.at(T0 + MIN, () => { t.submit({ kind: "count", count: 1 }, { idleBefore: undefined, version: 1, trial }); });
  await t.drain();
  const during = t.sent.filter((s) => s.at > T0 && s.at < T0 + 10 * MIN);
  assert.ok(during.some((s) => s.box === "w3"), "positive control: the trial job did read the free boxes");
  assert.deepEqual(during.filter((s) => s.box === "w2"), []);
  t.done();
});

test("a box whose every case will be skipped is let go before the idle, and a job with nothing left does not idle", async () => {
  const t = idleHarness();
  const cases = ["one", "two"].map((id) => ({ id, url: `https://x.test/${id}`, body: {} }));
  const skip = { skipWhen: { environment: { absent: null } } };
  let held: string[] = [];
  t.at(T0 + MIN, () => { held = Object.keys(t.ledger.held()); });
  const some = t.submit(named("w2", "w3"), { pages: [], cases, groups: { one: {}, two: skip } });
  await t.drain();
  assert.deepEqual(held, ["w2"]);
  assert.equal(t.state(some).state, "done");
  const before = t.clock.now;
  const none = t.submit(named("w2", "w3"), { pages: [], cases, groups: { one: skip, two: skip } });
  await t.drain();
  assert.equal(t.clock.now, before);
  assert.deepEqual(t.state(none).captures.map((c) => c.status), ["skipped", "skipped"]);
  t.done();
});

test("`fleet job recapture` does not carry the idle over", async () => {
  const t = idleHarness();
  const source = t.submit(named("w2"), { pages: [], cases: [{ id: "one", url: "https://x.test/one", body: {} }], groups: {} });
  await t.drain();
  writeJsonAtomic(t.store.servicePath(), { pid: 1, commit: "c", startedAt: iso(t.clock.now), heartbeatAt: iso(t.clock.now) });
  const result = remote(["recapture"], { store: t.store, now: () => t.clock.now, stdin: () => JSON.stringify({ source, cases: ["one"], label: "A11-1002", submittedBy: "t@h" }) });
  assert.equal(result.code, 0, result.stderr);
  const request = (t.store.readRequest((JSON.parse(result.stdout) as { id: string }).id) as { value: JobRequest }).value;
  assert.deepEqual([request.idleBefore, request.version], [undefined, 2]);
  t.done();
});
