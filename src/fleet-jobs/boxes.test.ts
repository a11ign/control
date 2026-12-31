/**
 * A11-825: which boxes the job service may take when one is parked. A11-862: what it says of boxes that do not wake names them and holds no address.
 * Nothing reaches a box: a named parked box is refused before any wake, and the probes, the capture ledger and the wake are stood in for.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveDispatch } from "../fleet-dispatch.ts";
import type { wakeFleet } from "../fleet-wake.ts";
import { inventoryResolver } from "./boxes.ts";
import type { BoxRequest } from "./types.ts";
import { harness } from "./runner.fixture.ts";
import { staticResolver } from "./fake-fleet.ts";

const parked = { since: "2026-12-22", reason: "no answer to Wake on LAN" };
const inventory = () => [{ name: "a11y-worker-2", url: "http://127.0.0.1:1", parked }];

test("`ready` and a count never choose a parked box", async () => {
  for (const request of [{ kind: "ready" }, { kind: "count", count: 1 }] as const) {
    assert.deepEqual(await inventoryResolver({ inventory }).choose(request, new Set()), { refusal: "every box in the inventory is held by another job, or parked" });
  }
});

test("a named parked box is said with its reason, and no other box is", async () => {
  assert.deepEqual(await inventoryResolver({ inventory }).parked(["a11y-worker-2", "a11y-worker-3"]), ["a11y-worker-2  parked since 2026-12-22: no answer to Wake on LAN"]);
});

test("a job naming a parked box fails at once with that reason: while another job holds a box, and when the box also differs from the manifest", async () => {
  const chosen: string[] = [];
  const boxes = { ...staticResolver([]), parked: async () => ["w3  parked since 2026-12-22: dead"], choose: async () => { chosen.push("asked"); return { refusal: "x" }; } };
  const t = harness({ boxes, drift: () => ({ w3: "off the manifest" }) });
  assert.ok(t.ledger.tryTake({ id: "other", holder: "other", label: "A11-1", boxes: ["w2"], kind: "capture", ttlMs: 60_000 }).taken, "another job holds a box");
  const id = t.submit({ kind: "named", names: ["w3"] });
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.equal(t.state(id).reason, "w3  parked since 2026-12-22: dead");
  assert.deepEqual(chosen, [], "no box was chosen, so none was woken");
  t.done();
});

const ADDRESS = /\b\d{1,3}(\.\d{1,3}){3}\b/;
const fleet = () => [{ name: "w2", url: "http://10.0.0.2:8765" }, { name: "w3", url: "http://10.0.0.3:8765" }] as never;

/** The real resolver and `resolveDispatch`: every box probes as ready, then none comes up when woken. */
function deadFleet(state = "no-answer", detail = (host: string) => `connect EHOSTUNREACH ${host}:8765`) {
  const wake = (async (targets) => targets.map((t) => ({ ...t, state, packets: 15, detail: detail(t.host) }))) as typeof wakeFleet;
  const dispatch: typeof resolveDispatch = (asked, deps) => resolveDispatch(asked, { ...deps, probe: async () => ({ outcome: "ready" }) as never, readLoad: () => ({}) });
  return inventoryResolver({ inventory: fleet, wake, dispatch });
}

test("a count or `ready` job whose chosen boxes are all dead is refused by name, with no address", async () => {
  for (const request of [{ kind: "ready" }, { kind: "count", count: 2 }] as const) {
    const choice = await deadFleet().choose(request, new Set());
    assert.ok("refusal" in choice);
    assert.match(choice.refusal, /did not come up when woken, so left out: .*w2 .*EHOSTUNREACH w2:8765.*w3 .*EHOSTUNREACH w3:8765/);
    assert.doesNotMatch(choice.refusal, ADDRESS);
  }
});

test("once `noBoxWaitMs` has passed, that job's reason names the boxes and holds no address", async () => {
  for (const request of [{ kind: "ready" }, { kind: "count", count: 2 }] as const) {
    let clock = Date.UTC(2026, 11, 22, 12, 0, 0);
    const t = harness({ boxes: deadFleet(), now: () => clock, noBoxWaitMs: 1000 });
    const id = t.submit(request);
    await t.drain();
    assert.equal(t.store.readState(id), null, "inside the bound it still waits");
    clock += 2000;
    await t.drain();
    assert.equal(t.state(id).state, "failed");
    assert.match(t.state(id).reason!, /^no box could be had for 1s: .*w2 .*w3 /);
    assert.doesNotMatch(t.state(id).reason!, ADDRESS);
    t.done();
  }
});

test("a moved box's second address is in neither a named refusal nor a count's", async () => {
  const requests: BoxRequest[] = [{ kind: "named", names: ["w2", "w3"] }, { kind: "count", count: 2 }];
  for (const request of requests) {
    const choice = await deadFleet("moved", () => "10.0.0.99").choose(request, new Set());
    assert.ok("refusal" in choice);
    assert.match(choice.refusal, /answers at another address while inventory\.yml pins w2/);
    assert.doesNotMatch(choice.refusal, ADDRESS);
  }
});

test("A11-1114: the inventory gives each box its parked mark, and no address", async () => {
  const both = () => [...inventory(), { name: "a11y-worker-3", url: "http://127.0.0.1:1" }];
  assert.deepEqual(await inventoryResolver({ inventory: both }).inventory(), [{ name: "a11y-worker-2", parked }, { name: "a11y-worker-3" }]);
});

/** `w1` is on and the rest are powered down, as auto-off leaves an idle fleet. Every wake is noted, and `dead` never comes up. */
function idleFleet({ dead = [], now = () => 0 }: { dead?: string[]; now?: () => number } = {}) {
  const asked: string[][] = [];
  const boxes = ["w1", "w2", "w3"].map((name, i) => ({ name, url: `http://10.0.0.${i + 1}:8765` }));
  const wake = (async (targets) => { asked.push(targets.map((t) => t.name)); return targets.map((t) => ({ ...t, state: dead.includes(t.name) ? "no-answer" : "woken", packets: 1 })); }) as typeof wakeFleet;
  const dispatch: typeof resolveDispatch = (question, deps) => resolveDispatch(question, { ...deps, readLoad: () => ({ w1: 9, w2: 5, w3: 1 }),
    probe: async (url) => (url.includes("10.0.0.1:") ? { outcome: "ready" } : { outcome: "no-answer", message: "EHOSTUNREACH" }) });
  return { asked, resolver: inventoryResolver({ inventory: () => boxes as never, wake, dispatch, now }) };
}

const namesOf = (choice: Awaited<ReturnType<ReturnType<typeof inventoryResolver>["choose"]>>) => "refusal" in choice ? choice.refusal : choice.chosen.boxes.map((box) => box.name);

test("a count wakes sleeping boxes, the least loaded first, when too few are on", async () => {
  const { asked, resolver } = idleFleet();
  assert.deepEqual(namesOf(await resolver.choose({ kind: "count", count: 2 }, new Set())), ["w1", "w3"]);
  assert.deepEqual(namesOf(await resolver.choose({ kind: "count", count: 2 }, new Set(["w1"]))), ["w3", "w2"], "with every box that is on held by another job");
  assert.deepEqual(asked, [["w1", "w3"], ["w2", "w3"]]);
});

test("a count that enough ready boxes meet wakes no other, and `ready` takes what is on", async () => {
  const { asked, resolver } = idleFleet();
  assert.deepEqual(namesOf(await resolver.choose({ kind: "count", count: 1 }, new Set())), ["w1"]);
  assert.deepEqual(namesOf(await resolver.choose({ kind: "ready" }, new Set())), ["w1"]);
  assert.deepEqual(asked, [["w1"], ["w1"]]);
});

test("a box that did not come up is left alone for half an hour, and another is woken instead", async () => {
  let clock = 0;
  const { asked, resolver } = idleFleet({ dead: ["w3"], now: () => clock });
  const claimed = new Set(["w1"]);
  assert.match(String(namesOf(await resolver.choose({ kind: "count", count: 1 }, claimed))), /did not come up when woken, so left out: +w3 /);
  assert.deepEqual(namesOf(await resolver.choose({ kind: "count", count: 1 }, claimed)), ["w2"]);
  clock = 30 * 60_000;
  await resolver.choose({ kind: "count", count: 1 }, claimed);
  assert.deepEqual(asked, [["w3"], ["w2"], ["w3"]]);
});
