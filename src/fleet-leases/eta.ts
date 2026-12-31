import { inOrder, isLive } from "./grant.ts";
import type { Ledger, Waiter } from "./types.ts";

/**
 * WHEN A WAITER SHOULD START, PURE (A11-244). The queue is walked in order: each earlier waiter starts when its boxes are free, and then holds them for
 * its estimated duration. A time is a number of milliseconds; a string is an UNKNOWN and says why, so an input that is missing reads as "unknown
 * (reason)" and never as a guess that looks like a promise.
 */
export type When = number | string;

export type Estimate = { estimatedStart: number | null; reason: string | null };

const known = (when: When): when is number => typeof when === "number";

/** The latest of the times, or the first unknown among them. */
function latest(whens: When[]): When {
  const unknown = whens.find((w) => !known(w));
  return unknown ?? Math.max(...(whens as number[]));
}

/** The `n`-th earliest of the times (an unknown sorts last), or the unknown that stands in the way. */
function nthEarliest(whens: [string, When][], n: number): { when: When; boxes: string[] } {
  const sorted = [...whens].sort(([, a], [, b]) => (known(a) ? a : Infinity) - (known(b) ? b : Infinity));
  const chosen = sorted.slice(0, n);
  return { when: latest(chosen.map(([, when]) => when)), boxes: chosen.map(([box]) => box) };
}

export type EtaInput = {
  ledger: Ledger;
  now: number;
  waiterId: string;
  /** Every box in the inventory, for a count to be chosen from. Empty when it could not be read. */
  fleet: string[];
  /** How long a waiter will hold its boxes, or why that is not known. */
  durationOf: (waiter: Waiter) => number | string;
};

function freeTimes(ledger: Ledger, now: number, fleet: string[]): Map<string, When> {
  const free = new Map<string, When>(fleet.map((box) => [box, now]));
  for (const lease of ledger.leases) {
    if (lease.kind === "read") continue;
    for (const box of lease.boxes) {
      const end: When = lease.expectedEnd === null ? `${lease.holder} has no expected end` : Math.max(now, lease.expectedEnd);
      const before = free.get(box);
      free.set(box, before === undefined ? end : latest([before, end]));
    }
  }
  return free;
}

const sizeOf = (waiter: Waiter): number | null => "named" in waiter.want ? waiter.want.named.length : "count" in waiter.want ? waiter.want.count : null;

/** The estimated start of `waiterId`, from the live leases' `expectedEnd` and the earlier waiters' estimated durations. */
export function estimateStart({ ledger, now, waiterId, fleet, durationOf }: EtaInput): Estimate {
  const live = { ...ledger, leases: ledger.leases.filter((l) => isLive(l, now)), queue: ledger.queue.filter((w) => isLive(w, now)) };
  const free = freeTimes(live, now, fleet);
  for (const waiter of inOrder(live.queue)) {
    const start = startOf(waiter, free, now);
    if (waiter.id === waiterId) return known(start) ? { estimatedStart: start, reason: null } : { estimatedStart: null, reason: start };
    hold(waiter, start, durationOf(waiter), free);
  }
  return { estimatedStart: null, reason: `${waiterId} is not queued` };
}

/** The boxes a waiter may use and when each is free: a count's are all but those it cannot use. */
const usableBy = (waiter: Waiter, free: Map<string, When>): [string, When][] => [...free].filter(([box]) => !waiter.cannotUse?.includes(box));

/** An all-or-nothing waiter starts when its last box is free; a partial one (A11-1065) when its first is. */
function startOf(waiter: Waiter, free: Map<string, When>, now: number): When {
  const want = waiter.want;
  let start: When;
  if ("named" in want && !want.named.length) start = "which boxes it will use is not known yet";
  else if ("named" in want) {
    const boxes = want.named.map((box): [string, When] => [box, free.get(box) ?? now]);
    start = waiter.partial ? nthEarliest(boxes, 1).when : latest(boxes.map(([, when]) => when));
  } else if (free.size === 0) start = "the inventory could not be read, so the boxes a count can use are not known";
  else start = firstUsable(usableBy(waiter, free), waiter.partial || !("count" in want) ? 1 : want.count);
  return start;
}

/** `fleet job status` says why each box is left out under this reason (A11-1166). */
export const NO_USABLE_BOX = "no box it can use is known to come free";

/** When the `n`-th box it can use is free. A waiter that can use none now (A11-1114) has no start to tell. */
const firstUsable = (usable: [string, When][], n: number): When =>
  usable.length ? nthEarliest(usable, n).when : NO_USABLE_BOX;

/** After a waiter starts, its boxes are busy until it ends, or unknown when its start or its length is. */
function hold(waiter: Waiter, start: When, duration: number | string, free: Map<string, When>): void {
  const want = waiter.want;
  const boxes = "named" in want ? want.named : nthEarliest(usableBy(waiter, free), sizeOf(waiter) ?? 1).boxes;
  const end: When = !known(start) ? start : typeof duration === "string" ? duration : start + duration;
  for (const box of boxes) {
    const from = free.get(box) ?? start;
    // A partial waiter holds each box from the time it comes free, and not at all one that is still busy when it is done.
    if (waiter.partial && known(end) && known(from) && from >= end) continue;
    free.set(box, end);
  }
}
