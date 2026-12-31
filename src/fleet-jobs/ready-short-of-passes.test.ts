/**
 * A11-1166: a job that must have its boxes together and has fewer than its passes waits for the others, and fails only when the boxes it could ever use
 * (not parked) are fewer than its passes. A `ready` job wakes sleeping boxes to make up its passes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BoxResolver } from "./boxes.ts";
import { staticResolver } from "./fake-fleet.ts";
import { BOXES, harness } from "./runner.fixture.ts";
import type { BoxRequest, JobRequest } from "./types.ts";

const TWO = BOXES.slice(0, 2);
const HOUR = 60 * 60 * 1000;
const PAST_THE_LIMIT = 3 * HOUR;
const RELEASE = { layer: "nvda-worker" as const, package: "@a11ign/screenreader-worker", version: "0.30.7", code: "c" };
const trialRecord = (box: string) => ({ box, owner: "A11-9", release: "nvda-worker@0.30.7", code: "c", core: "7".repeat(40), startedAt: "2026-12-30T16:00:00Z" });

type Given = { parked?: string[]; asleep?: string[]; dead?: string[]; onTrial?: string[]; over?: Parameters<typeof harness>[0] };

/** Two boxes. A sleeping one is given to a count, which wakes it, and never to `ready`. A `dead` one does not wake, and a count drops it. */
function fleet({ parked = [], asleep = [], dead = [], onTrial = [], over = {} }: Given = {}) {
  const asked: BoxRequest[] = [];
  const trialled = new Set(onTrial);
  const base = staticResolver(TWO);
  const boxes: BoxResolver = {
    ...base,
    inventory: async () => TWO.map(({ name }) => ({ name, ...(parked.includes(name) ? { parked: { since: "2026-12-01", reason: "broken" } } : {}) })),
    choose: async (request, claimed, everyBox) => {
      asked.push(request);
      const out = new Set([...claimed, ...parked, ...(request.kind === "ready" ? [...asleep, ...dead] : [])]);
      const choice = await base.choose(request, out, everyBox);
      if (!("chosen" in choice) || request.kind === "ready") return choice;
      const { boxes: given } = choice.chosen;
      return { chosen: { ...choice.chosen, boxes: given.filter((box) => !dead.includes(box.name)),
        dropped: given.filter((box) => dead.includes(box.name)).map((box) => ({ ...box, reason: "did not come up when woken" })) } };
    },
  };
  let clock = Date.UTC(2026, 11, 30, 17, 0, 0);
  const t = harness({ boxes, now: () => clock, trials: () => ({ records: [...trialled].map(trialRecord) }), ...over });
  const submitTwoPasses = (boxes_: BoxRequest = { kind: "ready" }, extra: Partial<JobRequest> = {}) => t.submit(boxes_, { passes: 2, ...extra });
  const hold = (box: string) => assert.ok(t.ledger.tryTake({ id: "other", holder: "other", kind: "maintain", label: "A11-9", boxes: [box], ttlMs: 24 * HOUR }).taken);
  const waits = (id: string): boolean => t.store.readState(id) === null && t.ledger.place(id) !== null && t.ledger.leaseOf(id) === null;
  const later = async () => { clock += PAST_THE_LIMIT; await t.drain(); };
  return { ...t, asked, trialled, submitTwoPasses, hold, waits, later };
}

test("two boxes, one held by another job: a ready job of 2 passes stays queued, past the limit, and starts on both when it is let go", async () => {
  const t = fleet();
  t.hold("w3");
  const id = t.submitTwoPasses();
  await t.drain();
  assert.ok(t.waits(id), "queued, with nothing taken");
  t.ledger.renew("other", { ttlMs: 24 * HOUR, expectedEnd: null });
  await t.later();
  assert.ok(t.waits(id), "a held box sets no time limit");
  t.ledger.releaseAll("other");
  await t.drain();
  assert.deepEqual([t.state(id).state, [...t.state(id).boxes].sort()], ["done", ["w2", "w3"]]);
  t.done();
});

test("with the other box on a trial it waits past the limit, and starts when the box is put back", async () => {
  const t = fleet({ onTrial: ["w3"] });
  const id = t.submitTwoPasses();
  await t.drain();
  await t.later();
  assert.ok(t.waits(id));
  t.trialled.clear();
  await t.drain();
  assert.equal(t.state(id).state, "done");
  t.done();
});

test("a ready job of one pass with every box on a trial waits past the limit", async () => {
  const t = fleet({ onTrial: ["w2", "w3"] });
  const id = t.submit({ kind: "ready" });
  await t.drain();
  await t.later();
  assert.ok(t.waits(id));
  t.done();
});

test("it fails only when the unparked boxes are fewer than its passes", async () => {
  const t = fleet({ parked: ["w3"] });
  const id = t.submitTwoPasses();
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /2 passes need 2 different boxes and only 1 is given/);
  t.done();
});

test("a sleeping box is woken to make up the passes; a job the ready boxes meet asks for no count", async () => {
  const t = fleet({ asleep: ["w3"] });
  const id = t.submitTwoPasses();
  await t.drain();
  assert.deepEqual(t.asked, [{ kind: "ready" }, { kind: "count", count: 2 }]);
  assert.deepEqual([t.state(id).state, [...t.state(id).boxes].sort()], ["done", ["w2", "w3"]]);
  t.asked.length = 0;
  t.submit({ kind: "ready" });
  await t.drain();
  assert.deepEqual(t.asked, [{ kind: "ready" }]);
  t.done();
});

test("with nothing held or on trial, a job still short fails after the limit and says why", async () => {
  const t = fleet({ over: { drift: () => ({ w3: "off the manifest: Edge is 1, the manifest wants 2" }) } });
  const id = t.submitTwoPasses();
  await t.drain();
  assert.ok(t.waits(id), "inside the limit it waits");
  await t.later();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason ?? "", /^no box could be had for 2h.*: 1 of the 2 boxes its passes need could be had$/);
  t.done();
});

test("an all-at-once count short of its passes waits too, and is asked once a look", async () => {
  const t = fleet({ onTrial: ["w3"] });
  const id = t.submitTwoPasses({ kind: "count", count: 2 }, { allAtOnce: true });
  await t.drain();
  assert.ok(t.waits(id));
  assert.deepEqual(t.asked, [{ kind: "count", count: 2 }]);
  t.done();
});

test("a trial job fails when fewer unparked boxes carry its release than its passes, and waits for one that is held", async () => {
  // w3 serves another code than the release, and no record puts it on the trial.
  const alone = fleet({ onTrial: ["w2"], over: { health: async (box) => ({ busy: false, code: box.name === "w2" ? "c" : "m", environment: {}, policy: {} }) } });
  const short = alone.submitTwoPasses({ kind: "ready" }, { trial: RELEASE });
  await alone.drain();
  assert.match(alone.state(short).reason ?? "", /only 1 is given/);
  alone.done();
  const both = fleet({ onTrial: ["w2", "w3"] });
  both.hold("w3");
  const id = both.submitTwoPasses({ kind: "ready" }, { trial: RELEASE });
  await both.drain();
  assert.ok(both.waits(id), JSON.stringify(both.store.readState(id)));
  both.done();
});

test("a box that does not wake does not count: the job stays queued and does not run both passes on one", async () => {
  const t = fleet({ dead: ["w3"] });
  const id = t.submitTwoPasses();
  await t.drain();
  assert.ok(t.waits(id), JSON.stringify(t.store.readState(id)));
  t.done();
});

test("no box is woken when too few could be had for that to help", async () => {
  const t = fleet({ asleep: ["w2"], onTrial: ["w3"] });
  const id = t.submitTwoPasses();
  await t.drain();
  assert.deepEqual(t.asked, [{ kind: "ready" }]);
  assert.ok(t.waits(id));
  t.done();
});

test("an each-box or idle-first job with no box on wakes none", async () => {
  for (const extra of [{ eachBox: true }, { idleBefore: 1 }] as Partial<JobRequest>[]) {
    const t = fleet({ asleep: ["w2", "w3"] });
    const id = t.submit({ kind: "ready" }, extra);
    await t.drain();
    assert.deepEqual(t.asked, [{ kind: "ready" }], JSON.stringify(extra));
    assert.ok(t.waits(id));
    t.done();
  }
});

test("an all-at-once count of 2 passes with every box on a trial waits past the limit", async () => {
  const t = fleet({ onTrial: ["w2", "w3"] });
  const id = t.submitTwoPasses({ kind: "count", count: 2 }, { allAtOnce: true });
  await t.drain();
  await t.later();
  assert.ok(t.waits(id), JSON.stringify(t.store.readState(id)));
  t.done();
});

/** w3 is silent until a count has woken it. */
function trialFleet(given: Given) {
  const woken = new Set<string>();
  const t = fleet({ ...given, over: { health: async (box) => box.name === "w3" && !woken.has("w3") ? null : { busy: false, code: "c", environment: {}, policy: {} }, ...given.over } });
  const choose = t.deps.boxes.choose.bind(t.deps.boxes);
  t.deps.boxes.choose = async (request, claimed, everyBox) => {
    const choice = await choose(request, claimed, everyBox);
    if (request.kind === "count" && "chosen" in choice) for (const { name } of choice.chosen.boxes) woken.add(name);
    return choice;
  };
  return t;
}

test("a ready trial job wakes a sleeping box that carries its release", async () => {
  const t = trialFleet({ onTrial: ["w2", "w3"], asleep: ["w3"] });
  const id = t.submitTwoPasses({ kind: "ready" }, { trial: RELEASE });
  await t.drain();
  assert.deepEqual([t.state(id).state, [...t.state(id).boxes].sort()], ["done", ["w2", "w3"]]);
  t.done();
});

test("a trial job whose sleeping box cannot be woken waits up to the limit, and does not fail at once", async () => {
  const t = trialFleet({ onTrial: ["w2", "w3"], dead: ["w3"] });
  const id = t.submitTwoPasses({ kind: "ready" }, { trial: RELEASE });
  await t.drain();
  assert.ok(t.waits(id), JSON.stringify(t.store.readState(id)));
  await t.later();
  assert.equal(t.state(id).state, "failed");
  t.done();
});

test("a sleeping trial box the drift record holds only its worker code against is woken", async () => {
  const woken = new Set<string>();
  const health = async (box: { name: string }) => box.name === "w3" && !woken.has("w3") ? null : { busy: false, code: "c", environment: {}, policy: {} };
  const drift = () => ({ w3: "off the manifest: Worker code is c" });
  const t = fleet({ onTrial: ["w2", "w3"], asleep: ["w3"], over: { health, drift, driftFields: () => ({ w3: ["Worker code"] }) } });
  const choose = t.deps.boxes.choose.bind(t.deps.boxes);
  t.deps.boxes.choose = async (request, claimed, everyBox) => {
    if (request.kind === "count") woken.add("w3");
    return choose(request, claimed, everyBox);
  };
  const id = t.submitTwoPasses({ kind: "ready" }, { trial: RELEASE });
  await t.drain();
  assert.equal(t.state(id).state, "done", JSON.stringify(t.state(id)));
  t.done();
});

test("a silent trial box that another job holds is not asked for", async () => {
  const t = trialFleet({ onTrial: ["w2", "w3"], asleep: ["w3"] });
  t.hold("w3");
  const id = t.submitTwoPasses({ kind: "ready" }, { trial: RELEASE });
  await t.drain();
  assert.deepEqual(t.asked, [{ kind: "ready" }]);
  assert.ok(t.waits(id));
  t.done();
});

test("an all-at-once count given one box of two, both free to be had, is not asked a second time", async () => {
  const t = fleet();
  const choose = t.deps.boxes.choose.bind(t.deps.boxes);
  t.deps.boxes.choose = async (request, claimed, everyBox) => choose(request, new Set([...claimed, "w3"]), everyBox);
  t.submitTwoPasses({ kind: "count", count: 2 }, { allAtOnce: true });
  await t.drain();
  assert.deepEqual(t.asked, [{ kind: "count", count: 2 }]);
  t.done();
});

test("a ready job whose count is refused waits, and fails after the limit with the reason", async () => {
  const t = fleet({ asleep: ["w3"] });
  const choose = t.deps.boxes.choose.bind(t.deps.boxes);
  t.deps.boxes.choose = async (request, claimed, everyBox) => request.kind === "count" ? { refusal: "made-up refusal" } : choose(request, claimed, everyBox);
  const id = t.submitTwoPasses();
  await t.drain();
  await t.later();
  assert.match(t.state(id).reason ?? "", /^no box could be had for /);
  t.done();
});

test("a job that starts on any of its boxes is not held back for want of one for each pass", async () => {
  const t = fleet();
  t.hold("w3");
  const id = t.submitTwoPasses({ kind: "count", count: 2 });
  // One tick and no wait for the end: it goes on waiting for the held box.
  await t.runner.tick();
  assert.equal(t.store.readState(id)?.ok, true, "it has started on the free box");
  t.ledger.releaseAll("other");
  await t.drain();
  t.done();
});
