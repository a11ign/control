/** A11-825: which boxes the job service may take when one is parked. Nothing reaches a box: a named parked box is refused before any wake. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { inventoryResolver } from "./boxes.ts";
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
