/**
 * THE RULES OF BOOKING (A11-244): compatibility in both directions, expiry, and the order a queue is served in. All pure, so no clock and no file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { availability, compatible, liveOf, mayTake, mayTakeNow, placeOf, queuedFor } from "./grant.ts";
import { LEDGER_VERSION } from "./types.ts";
import type { Lease, LeaseKind, Ledger, Waiter, Want } from "./types.ts";

const T = 1_000_000;
const lease = (id: string, kind: LeaseKind, boxes: string[], expiresAt = T + 60_000): Lease =>
  ({ id, holder: `h:${id}`, kind, boxes, label: id, takenAt: T, renewedAt: T, expiresAt, expectedEnd: null });
const waiter = (id: string, want: Want, enqueuedAt: number, over: Partial<Waiter> = {}): Waiter =>
  ({ id, holder: `h:${id}`, kind: "capture", want, enqueuedAt, expiresAt: T + 60_000, label: id, ...over });
const ledger = (leases: Lease[] = [], queue: Waiter[] = []): Ledger => ({ version: LEDGER_VERSION, leases, queue });

test("capture and maintain are exclusive with everything but a read beside a capture", () => {
  const kinds: LeaseKind[] = ["capture", "maintain", "read"];
  const shared = kinds.flatMap((a) => kinds.filter((b) => compatible(a, b)).map((b) => `${a}+${b}`)).sort();
  assert.deepEqual(shared, ["capture+read", "read+capture", "read+read"], "and nothing else is shared, in either direction");
});

test("a read is taken beside a capture and beside another read, and refused beside a maintain", () => {
  assert.equal(mayTakeNow(ledger([lease("c", "capture", ["w1"])]), "read", ["w1"]).taken, true);
  assert.equal(mayTakeNow(ledger([lease("r", "read", ["w1"])]), "read", ["w1"]).taken, true);
  const refused = mayTakeNow(ledger([lease("m", "maintain", ["w1"])]), "read", ["w1"]);
  assert.equal(refused.taken, false);
  assert.deepEqual(!refused.taken && refused.heldBy, { w1: ["h:m"] }, "it names who is in the way");
});

test("a capture or a maintain is refused beside any live lease on the box, and a read does not block a capture", () => {
  for (const kind of ["capture", "maintain"] as const) {
    assert.equal(mayTakeNow(ledger([lease("c", "capture", ["w1"])]), kind, ["w1"]).taken, false);
    assert.equal(mayTakeNow(ledger([lease("m", "maintain", ["w1"])]), kind, ["w1"]).taken, false);
  }
  assert.equal(mayTakeNow(ledger([lease("r", "read", ["w1"])]), "capture", ["w1"]).taken, true);
  assert.equal(mayTakeNow(ledger([lease("r", "read", ["w1"])]), "maintain", ["w1"]).taken, false, "a maintain does not land in the middle of a read");
});

test("a take is all the boxes or none, and names the holders of the ones that are in the way", () => {
  const taken = mayTakeNow(ledger([lease("c", "capture", ["w2"])]), "capture", ["w1", "w2", "w3"]);
  assert.equal(taken.taken, false);
  assert.deepEqual(!taken.taken && taken.heldBy, { w2: ["h:c"] });
});

test("the lease a holder already has does not block it taking again, which is how a holder renews or resumes", () => {
  assert.equal(mayTakeNow(ledger([lease("c", "capture", ["w1"])]), "capture", ["w1"], { exceptId: "c" }).taken, true);
});

test("a lease and a queue entry past their expiry are stale and ignored", () => {
  const stale = ledger([lease("old", "capture", ["w1"], T - 1), lease("edge", "capture", ["w2"], T)], [waiter("q", { named: ["w3"] }, 1, { expiresAt: T })]);
  const live = liveOf(stale, T);
  assert.deepEqual(live.leases, [], "expiresAt <= now is stale");
  assert.deepEqual(live.queue, []);
  assert.equal(mayTakeNow(live, "capture", ["w1", "w2"]).taken, true);
});

test("named waiters are served in the order they queued, and a later one cannot take a box an earlier one named", () => {
  const l = ledger([lease("c", "capture", ["w1"])], [waiter("a", { named: ["w1", "w2"] }, 1), waiter("b", { named: ["w2", "w3"] }, 2)]);
  assert.equal(availability(l, "a").grantable, false, "a waits for w1");
  const b = availability(l, "b");
  assert.equal(b.grantable, false, "b waits although w3 is free and w2 is not held: a reserved w2 first");
  assert.deepEqual(b.excluded, { w1: ["h:c", "h:a"], w2: ["h:a"] }, "w1 is held by c and reserved by a");
  assert.deepEqual(b.waitingOn, ["h:a"]);
});

test("a named waiter whose boxes nobody wants ahead of it is served at once, even while another waits", () => {
  const l = ledger([lease("c", "capture", ["w1"])], [waiter("a", { named: ["w1"] }, 1), waiter("b", { named: ["w3"] }, 2)]);
  assert.equal(availability(l, "b").grantable, true);
});

test("ties in enqueuedAt are broken by id", () => {
  const l = ledger([], [waiter("b", { named: ["w1"] }, 5), waiter("a", { named: ["w1"] }, 5)]);
  assert.equal(availability(l, "a").grantable, true);
  assert.equal(availability(l, "b").grantable, false);
  assert.deepEqual(placeOf(l, "b"), { place: 2, of: 2 });
});

test("a waiter for any N boxes that has not said what it cannot use reserves every box: nobody behind it is served while it waits", () => {
  const l = ledger([lease("c", "capture", ["w1"])], [waiter("big", { count: 3 }, 1), waiter("small", { named: ["w2"] }, 2), waiter("small2", { count: 1 }, 3)]);
  assert.equal(availability(l, "big").grantable, true, "it holds the turn; the caller finds it cannot choose 3 boxes yet");
  for (const id of ["small", "small2"]) {
    const a = availability(l, id);
    assert.equal(a.grantable, false, id);
    assert.match(a.reason ?? "", /h:big/);
  }
});

test("a waiter for every ready box reserves every box too", () => {
  const l = ledger([], [waiter("all", { ready: true }, 1), waiter("one", { named: ["w1"] }, 2)]);
  assert.equal(availability(l, "one").grantable, false);
});

test("once the count waiter has taken its boxes the next waiter is served", () => {
  const l = ledger([lease("big", "capture", ["w1", "w2", "w3"])], [waiter("small", { named: ["w4"] }, 2)]);
  assert.equal(availability(l, "small").grantable, true);
});

test("a maintain waiter queues behind a capture waiter for the same box, and waits for a read too", () => {
  const l = ledger([lease("r", "read", ["w1"])], [waiter("job", { named: ["w1"] }, 1), waiter("freeze", { named: ["w1"] }, 2, { kind: "maintain" })]);
  assert.equal(availability(l, "job").grantable, true, "a capture is not blocked by a read");
  assert.equal(availability(l, "freeze").grantable, false);
});

test("mayTake refuses a named waiter other boxes than it named, and a box a lease holds", () => {
  const l = ledger([lease("c", "capture", ["w2"])], [waiter("n", { named: ["w1", "w2"] }, 1), waiter("any", { count: 2 }, 2)]);
  assert.match((mayTake(l, "n", ["w1"]) as { reason: string }).reason, /asked for w1, w2, not w1/);
  assert.equal(mayTake(l, "n", ["w1", "w2"]).taken, false);
  const l2 = ledger([lease("c", "capture", ["w2"])], [waiter("any", { count: 2 }, 1)]);
  assert.equal(mayTake(l2, "any", ["w2", "w3"]).taken, false, "a count waiter may take any boxes but a held one");
  assert.equal(mayTake(l2, "any", ["w3", "w4"]).taken, true);
});

test("respectQueue leaves alone a box a named waiter wants, and every box while a count waiter queues", () => {
  const named = ledger([], [waiter("n", { named: ["w1"] }, 1)]);
  assert.equal(mayTakeNow(named, "maintain", ["w1"], { respectQueue: true }).taken, false);
  assert.equal(mayTakeNow(named, "maintain", ["w2"], { respectQueue: true }).taken, true);
  const count = ledger([], [waiter("c", { count: 1 }, 1)]);
  assert.equal(mayTakeNow(count, "maintain", ["w2"], { respectQueue: true }).taken, false);
  assert.equal(mayTakeNow(count, "maintain", ["w2"]).taken, true, "a take that does not respect the queue ignores it (a resume)");
});

// ---- partial waiters (A11-1065)

test("a partial named waiter is served when one of its boxes is free, and takes some of them", () => {
  const l = ledger([lease("c", "capture", ["w2"])], [waiter("p", { named: ["w1", "w2"] }, 1, { partial: true })]);
  assert.equal(availability(l, "p").grantable, true);
  assert.equal(mayTake(l, "p", ["w1"]).taken, true);
  assert.equal(mayTake(l, "p", ["w2"]).taken, false, "a held box");
  assert.equal(mayTake(l, "p", ["w3"]).taken, false, "a box it did not name");
  assert.equal(mayTake(l, "p", []).taken, false);
  const none = ledger([lease("c", "capture", ["w1", "w2"])], [waiter("p", { named: ["w1", "w2"] }, 1, { partial: true })]);
  assert.equal(availability(none, "p").grantable, false);
});

test("an earlier partial waiter reserves the boxes it names, held or not", () => {
  const l = ledger([], [waiter("p", { named: ["w1", "w2"] }, 1, { partial: true }), waiter("one", { named: ["w1"] }, 2), waiter("other", { named: ["w3"] }, 3)]);
  assert.equal(availability(l, "one").grantable, false);
  assert.equal(availability(l, "other").grantable, true, "it holds no line");
});

test("an earlier partial count waiter reserves every box but those it cannot use", () => {
  const l = ledger([], [waiter("p", { count: 3 }, 1, { partial: true, cannotUse: ["w9"] }), waiter("good", { named: ["w1"] }, 2), waiter("bad", { named: ["w9"] }, 3), waiter("any", { count: 1 }, 4)]);
  const good = availability(l, "good");
  assert.equal(good.grantable, false);
  assert.match(good.reason ?? "", /w1 is held by h:p/);
  assert.equal(availability(l, "bad").grantable, true);
  assert.equal(mayTake(l, "bad", ["w9"]).taken, true);
  const behind = ledger([], [waiter("p", { count: 3 }, 1, { partial: true, cannotUse: ["w9"] }), waiter("any", { count: 1 }, 4)]);
  const any = availability(behind, "any");
  assert.deepEqual([any.grantable, any.only], [true, ["w9"]]);
  assert.equal(mayTake(behind, "any", ["w1"]).taken, false);
  assert.equal(mayTake(behind, "any", ["w9"]).taken, true);
  const full = ledger([], [waiter("p", { count: 3 }, 1, { partial: true }), waiter("any", { count: 1 }, 2)]);
  assert.equal(availability(full, "any").grantable, false, "it can use any box, so nothing is left");
});

test("only the boxes every partial count waiter ahead cannot use are left for those behind", () => {
  const l = ledger([], [waiter("p", { count: 3 }, 1, { partial: true, cannotUse: ["w8", "w9"] }), waiter("q", { count: 2 }, 2, { partial: true, cannotUse: ["w9"] }), waiter("last", { count: 1 }, 3)]);
  assert.deepEqual(availability(l, "last").only, ["w9"]);
});

test("a partial count waiter takes up to what it still wants", () => {
  const l = ledger([], [waiter("p", { count: 2 }, 1, { partial: true })]);
  assert.equal(mayTake(l, "p", ["w1"]).taken, true);
  assert.equal(mayTake(l, "p", ["w1", "w2", "w3"]).taken, false);
});

test("an all-at-once count waiter ahead reserves its boxes against a partial one", () => {
  const l = ledger([], [waiter("big", { count: 3 }, 1), waiter("p", { named: ["w1", "w2"] }, 2, { partial: true })]);
  assert.equal(availability(l, "p").grantable, false);
});

test("a count waiter is not queued for a box it cannot use", () => {
  const l = ledger([], [waiter("p", { count: 2 }, 1, { partial: true, cannotUse: ["w9"] })]);
  assert.deepEqual(queuedFor(l, "w9"), []);
  assert.deepEqual(queuedFor(l, "w1"), ["h:p"]);
  assert.equal(mayTakeNow(l, "maintain", ["w9"], { respectQueue: true }).taken, true);
});

// ---- a waiter holds up only the boxes it can use (A11-1114)

test("an all-or-nothing waiter for a number of boxes, or every ready one, holds up only the boxes it can use", () => {
  for (const want of [{ count: 3 }, { ready: true as const }]) {
    const big = waiter("big", want, 1, { cannotUse: ["w9"] });
    const behind = (w: Waiter): Ledger => ledger([], [big, w]);
    assert.equal(availability(behind(waiter("good", { named: ["w1"] }, 2)), "good").grantable, false);
    assert.equal(mayTake(behind(waiter("bad", { named: ["w9"] }, 2)), "bad", ["w9"]).taken, true);
    const any = behind(waiter("any", { count: 1 }, 2));
    assert.deepEqual([availability(any, "any").grantable, availability(any, "any").only], [true, ["w9"]]);
    assert.equal(mayTake(any, "any", ["w1"]).taken, false);
  }
});

test("a named job waits on the jobs ahead that may use a box it cannot have, and on no other", () => {
  const ahead = [waiter("cannot", { count: 1 }, 1, { partial: true, cannotUse: ["w1"] }), waiter("can", { count: 2 }, 2, { cannotUse: ["w9"] })];
  const l = ledger([lease("c", "capture", ["w1"])], [...ahead, waiter("n", { named: ["w1"] }, 3)]);
  assert.deepEqual(availability(l, "n").waitingOn, ["h:c", "h:can"]);
  assert.equal(availability(l, "n").reason, "w1 is held by h:c, h:can");
});

test("a count job waits on what is in the way of the boxes it can use; without the inventory, on every count job ahead", () => {
  const ahead = [waiter("near", { count: 1 }, 1, { partial: true, cannotUse: ["w2"] }), waiter("far", { count: 1 }, 2, { partial: true, cannotUse: ["w1"] })];
  const mine = waiter("mine", { count: 1 }, 3, { partial: true, cannotUse: ["w2"] });
  const held = availability(ledger([lease("c", "capture", ["w3"])], [...ahead, mine]), "mine", ["w1", "w2", "w3"]);
  assert.equal(held.grantable, false);
  assert.deepEqual(held.waitingOn, ["h:near", "h:c", "h:far"], "w1 is near's; w3 is leased, and near's and far's");
  const free = ledger([], [...ahead, mine]);
  assert.deepEqual(availability(free, "mine", ["w1", "w2"]).waitingOn, ["h:near"], "far may use only w2 of these, which mine cannot");
  assert.deepEqual(availability(free, "mine").waitingOn, ["h:near", "h:far"]);
});

test("a count waiter left only a box it cannot use still says who is in the way of its own", () => {
  const big = waiter("big", { count: 2 }, 1, { cannotUse: ["w4"] });
  const l = ledger([lease("c", "capture", ["w2"])], [big, waiter("one", { count: 1 }, 2, { partial: true, cannotUse: ["w4"] })]);
  const a = availability(l, "one", ["w2", "w4"]);
  assert.deepEqual([a.grantable, a.waitingOn], [true, ["h:c", "h:big"]]);
  assert.deepEqual(availability(l, "one", ["w2", "w4", "w5"]).waitingOn, ["h:c", "h:big"], "w5 is big's too");
  const alone = ledger([], [waiter("one", { count: 1 }, 2, { cannotUse: ["w4"] })]);
  assert.deepEqual(availability(alone, "one", ["w2", "w4"]).waitingOn, [], "w2 is free for it");
});

test("a count waiter with a box free for it waits on nobody, and neither does one asked about without the inventory", () => {
  const big = waiter("big", { count: 2 }, 1, { cannotUse: ["w2", "w4"] });
  const l = ledger([lease("c", "capture", ["w3"])], [big, waiter("one", { count: 1 }, 2, { cannotUse: ["w4"] })]);
  assert.deepEqual(availability(l, "one", ["w2", "w3", "w4"]).waitingOn, []);
  assert.deepEqual(availability(l, "one").waitingOn, []);
});
