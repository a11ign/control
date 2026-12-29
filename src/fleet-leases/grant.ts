import type { Lease, LeaseKind, Ledger, Waiter } from "./types.ts";

/**
 * THE RULES OF BOOKING, PURE (A11-244). Every rule is here and every one is tested here; the ledger only reads the file, calls these under its mutex,
 * and writes the answer.
 *
 * COMPATIBILITY. `capture` and `maintain` are exclusive. `read` is shared with `read` and with `capture`, and refused beside `maintain`.
 * EXPIRY. A lease or a queue entry whose `expiresAt` has passed is STALE: it is ignored when deciding and dropped at the next write.
 * FAIRNESS. The queue is served in `enqueuedAt` order, and a box goes to the oldest waiter that can use it: a waiter holds up only the boxes it can use
 * (A11-1114). One for named boxes reserves those against the waiters behind it. One for "any N" or "every ready" box, all-or-nothing or partial,
 * reserves every box except those it says it cannot use, so a large job is never starved by a stream of small ones.
 */

export function compatible(a: LeaseKind, b: LeaseKind): boolean {
  if (a === "read") return b !== "maintain";
  return a === "capture" && b === "read";
}

export const isLive = (entry: { expiresAt: number }, now: number): boolean => entry.expiresAt > now;

/** The ledger as it stands at `now`: stale leases and stale queue entries are not in it. */
export function liveOf(ledger: Ledger, now: number): Ledger {
  return { ...ledger, leases: ledger.leases.filter((l) => isLive(l, now)), queue: ledger.queue.filter((w) => isLive(w, now)) };
}

const byTurn = (a: Waiter, b: Waiter): number => a.enqueuedAt - b.enqueuedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The waiters in the order they are served. */
export const inOrder = (queue: Waiter[]): Waiter[] => [...queue].sort(byTurn);

const isNamed = (w: Waiter): w is Waiter & { want: { named: string[] } } => "named" in w.want;

/** A waiter for a number of boxes, or every ready one: it may use any box but those in its `cannotUse`. */
const takesAnyBox = (w: Waiter): boolean => !isNamed(w);

/** The live leases on `box` that a lease of `kind` cannot share it with, other than the one `exceptId` holds. */
export function blockers(ledger: Ledger, box: string, kind: LeaseKind, exceptId?: string): Lease[] {
  return ledger.leases.filter((l) => l.id !== exceptId && l.boxes.includes(box) && !compatible(l.kind, kind));
}

export type Availability = {
  /**
   * Whether the waiter may take boxes now: for named boxes, all of them are free (a partial waiter: one of them); for a count or `ready`, some box is
   * neither held nor reserved by a waiter ahead.
   */
  grantable: boolean;
  /** Boxes it cannot have now, and the holders in the way (a lease's holder, or the earlier waiter that reserved the box). */
  excluded: Record<string, string[]>;
  /** Every holder in the way of a box it could use, while it can have none of them. */
  waitingOn: string[];
  /** Why it is not grantable, in words. */
  reason: string | null;
  /** The only boxes it may have, when an earlier count or `ready` waiter reserves all others; null when no such waiter is ahead. */
  only: string[] | null;
};

const unique = (values: string[]): string[] => [...new Set(values)];

/** The boxes a waiter cannot have, with who has each: a live lease it cannot share, or a waiter ahead of it that named the box. */
function excludedFrom(ledger: Ledger, waiter: Waiter, earlier: Waiter[]): Record<string, string[]> {
  const excluded: Record<string, string[]> = {};
  const exclude = (box: string, holder: string): void => { excluded[box] = unique([...(excluded[box] ?? []), holder]); };
  for (const lease of ledger.leases) {
    if (lease.id !== waiter.id && !compatible(lease.kind, waiter.kind)) for (const box of lease.boxes) exclude(box, lease.holder);
  }
  for (const before of earlier) if (isNamed(before)) for (const box of before.want.named) exclude(box, before.holder);
  return excluded;
}

/** The boxes none of the count or `ready` waiters ahead can use, so all that is left for a waiter behind them. Null when there are none ahead. */
const leftBy = (ahead: Waiter[]): string[] | null =>
  ahead.length ? ahead[0]!.cannotUse?.filter((box) => ahead.every((w) => w.cannotUse?.includes(box))) ?? [] : null;

type Block = { waitingOn: string[]; reason: string };

/** Who has each box: the holders of its live leases and of the earlier named waiters (`excluded`), and the earlier count or `ready` waiters that may use it. */
type Holders = { excluded: Record<string, string[]>; reservers: (box: string) => string[]; of: (box: string) => string[] };

function holdersOf(excluded: Record<string, string[]>, anyBoxAhead: Waiter[]): Holders {
  const reservers = (box: string): string[] => anyBoxAhead.filter((w) => mayUse(w, box)).map((w) => w.holder);
  return { excluded, reservers, of: (box) => unique([...(excluded[box] ?? []), ...reservers(box)]) };
}

/** A count or `ready` waiter with no box left. With the inventory, only what is in the way of a box it could use is named; without it, every job ahead. */
function noBoxLeft(waiter: Waiter, { reservers, of }: Holders, anyBoxAhead: Waiter[], fleet: string[]): Block {
  const usable = fleet.filter((box) => mayUse(waiter, box));
  const all = anyBoxAhead.map((w) => w.holder);
  const ahead = unique(fleet.length ? usable.flatMap(reservers) : all);
  const waitingOn = fleet.length ? unique(usable.flatMap(of)) : ahead;
  return { waitingOn, reason: ahead.length ? `${ahead.join(", ")} is ahead of it in the queue for every box it could use` : "no box it could use is free" };
}

/** Whether a count or `ready` waiter could use no box of the inventory now: each it can use is held, or reserved by a job ahead. */
const nothingForIt = (waiter: Waiter, excluded: Record<string, string[]>, only: string[] | null, fleet: string[]): boolean =>
  fleet.length > 0 && fleet.every((box) => !mayUse(waiter, box) || box in excluded || (only !== null && !only.includes(box)));

/**
 * Who a waiter that is not blocked waits on all the same: the box left for it may be one it cannot use (`cannotUse` does not decide `grantable`, or a
 * job whose free box was not ready would never look again), and then what is in the way of its own boxes is still said.
 */
function stillInTheWay(waiter: Waiter, excluded: Record<string, string[]>, anyBoxAhead: Waiter[], fleet: string[]): string[] {
  if (isNamed(waiter) || !nothingForIt(waiter, excluded, leftBy(anyBoxAhead), fleet)) return [];
  return noBoxLeft(waiter, holdersOf(excluded, anyBoxAhead), anyBoxAhead, fleet).waitingOn;
}

/** Why the boxes keep a waiter waiting, or null. */
function blockedOnBoxes(waiter: Waiter, excluded: Record<string, string[]>, anyBoxAhead: Waiter[], fleet: string[]): Block | null {
  const only = leftBy(anyBoxAhead);
  const holders = holdersOf(excluded, anyBoxAhead);
  if (!isNamed(waiter)) {
    if (!only || only.some((box) => !excluded[box])) return null;
    return noBoxLeft(waiter, holders, anyBoxAhead, fleet);
  }
  const stuck = waiter.want.named.filter((box) => excluded[box] || (only && !only.includes(box)));
  // A partial waiter needs one box it can have, an all-or-nothing one every box it named.
  if (!(waiter.partial ? stuck.length === waiter.want.named.length : stuck.length)) return null;
  return { waitingOn: unique(stuck.flatMap(holders.of)), reason: stuck.map((box) => `${box} is held by ${holders.of(box).join(", ")}`).join("; ") };
}

/**
 * What a queued waiter can have right now. `ledger` must already be live (`liveOf`). The waiter is looked up by `id`; one that is not queued is a
 * caller's mistake and reads as not grantable. `fleet` is the inventory's names, for `waitingOn` to say who is in the way of a count; empty when unread.
 */
export function availability(ledger: Ledger, waiterId: string, fleet: string[] = []): Availability {
  const queue = inOrder(ledger.queue);
  const at = queue.findIndex((w) => w.id === waiterId);
  if (at < 0) return { grantable: false, excluded: {}, waitingOn: [], reason: `${waiterId} is not in the queue`, only: null };
  const waiter = queue[at]!;
  const earlier = queue.slice(0, at);
  const excluded = excludedFrom(ledger, waiter, earlier);
  const anyBoxAhead = earlier.filter(takesAnyBox);
  const block = blockedOnBoxes(waiter, excluded, anyBoxAhead, fleet);
  const waitingOn = block?.waitingOn ?? stillInTheWay(waiter, excluded, anyBoxAhead, fleet);
  return { grantable: block === null, excluded, waitingOn, reason: block?.reason ?? null, only: leftBy(anyBoxAhead) };
}

/** A waiter's place, counting from 1, and how many wait. `null` for one that is not in the live queue. */
export function placeOf(ledger: Ledger, waiterId: string): { place: number; of: number } | null {
  const queue = inOrder(ledger.queue);
  const at = queue.findIndex((w) => w.id === waiterId);
  return at < 0 ? null : { place: at + 1, of: queue.length };
}

export type Taking = { taken: true } | { taken: false; heldBy: Record<string, string[]>; reason: string };

/** Why these are not boxes the waiter asked for, or null: an all-or-nothing named waiter takes exactly what it named, a partial one some of what it still wants. */
function notAskedFor(waiter: Waiter, boxes: string[]): string | null {
  if (isNamed(waiter)) {
    const { named } = waiter.want;
    const whole = waiter.partial || named.every((box) => boxes.includes(box));
    return boxes.length && whole && boxes.every((box) => named.includes(box)) ? null : `${waiter.holder} asked for ${named.join(", ")}, not ${boxes.join(", ")}`;
  }
  if (!waiter.partial || !("count" in waiter.want)) return null;
  return boxes.length && boxes.length <= waiter.want.count ? null : `${waiter.holder} still asks for ${waiter.want.count} boxes, not ${boxes.length}`;
}

/** Whether `waiterId` may take exactly `boxes` now. All of them or none: when none, the answer names who is in the way. */
export function mayTake(ledger: Ledger, waiterId: string, boxes: string[]): Taking {
  const waiter = ledger.queue.find((w) => w.id === waiterId);
  const a = availability(ledger, waiterId);
  if (!waiter) return { taken: false, heldBy: {}, reason: a.reason ?? "not queued" };
  const other = notAskedFor(waiter, boxes);
  if (other) return { taken: false, heldBy: {}, reason: other };
  const stuck = boxes.filter((box) => a.excluded[box]);
  const heldBy = Object.fromEntries(stuck.map((box) => [box, a.excluded[box]!]));
  if (!a.grantable) return { taken: false, heldBy, reason: a.reason ?? "not grantable" };
  if (stuck.length) return { taken: false, heldBy, reason: stuck.map((box) => `${box} is held by ${a.excluded[box]!.join(", ")}`).join("; ") };
  const reserved = a.only ? boxes.filter((box) => !a.only!.includes(box)) : [];
  return reserved.length ? { taken: false, heldBy: {}, reason: `${reserved.join(", ")} is reserved by a job ahead of it` } : { taken: true };
}

/** Whether a waiter may use `box`: it named it, or it asks for any and has not said it cannot use this one. */
export const mayUse = (w: Waiter, box: string): boolean => isNamed(w) ? w.want.named.includes(box) : !w.cannotUse?.includes(box);

/** The holders of the waiters that may use `box`. */
export const queuedFor = (ledger: Ledger, box: string, exceptId?: string): string[] =>
  ledger.queue.filter((w) => w.id !== exceptId && mayUse(w, box)).map((w) => w.holder);

/**
 * A take that does not queue: the box is free of incompatible live leases now, or it is not taken. `respectQueue` also leaves alone a box an
 * earlier waiter named, and every box while a count or `ready` waiter is queued, because that waiter may use any of them. The lease `exceptId` holds
 * already does not count, so taking again renews.
 */
export function mayTakeNow(ledger: Ledger, kind: LeaseKind, boxes: string[], { exceptId, respectQueue = false }: { exceptId?: string; respectQueue?: boolean } = {}): Taking {
  const heldBy: Record<string, string[]> = {};
  for (const box of boxes) {
    const holders = [...blockers(ledger, box, kind, exceptId).map((l) => l.holder), ...(respectQueue ? queuedFor(ledger, box, exceptId) : [])];
    if (holders.length) heldBy[box] = unique(holders);
  }
  const stuck = Object.keys(heldBy);
  return stuck.length ? { taken: false, heldBy, reason: stuck.map((box) => `${box} is held by ${heldBy[box]!.join(", ")}`).join("; ") } : { taken: true };
}
