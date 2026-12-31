import { NO_USABLE_BOX, estimateStart } from "../fleet-leases/eta.ts";
import { availability, placeOf } from "../fleet-leases/grant.ts";
import type { Estimate } from "../fleet-leases/eta.ts";
import type { LeaseLedger } from "../fleet-leases/ledger.ts";
import type { Waiter } from "../fleet-leases/types.ts";
import { leftOut } from "./cannot-use.ts";
import { holderOf } from "./claims.ts";
import type { IdleFleet } from "./idle-boxes.ts";
import type { JobStore } from "./store.ts";
import { FACTS_PAGE, askedBoxes, captureCount, isFactsJob } from "./types.ts";
import type { QueueView } from "./view.ts";

/**
 * WHERE A QUEUED JOB STANDS AND WHEN IT SHOULD START (A11-244), for `fleet job status` and `fleet lease list`. The ledger says who holds what and in
 * what order; the job store says how long a job is likely to hold its boxes. An estimate with an input missing is `unknown` and says which.
 */

/** How many of the most recent completed captures the mean is taken over. */
export const MEAN_OVER = 20;

/** A scheduled unit that waits for a box (the freeze, a shutdown) is assumed to hold it this long: it has no history of its own. */
export const MAINTAIN_ASSUMED_MS = 10 * 60_000;

/** The mean duration of the service's last `MEAN_OVER` completed captures, or null when it has completed none. A facts read is not a capture and is left out. */
export function meanCaptureMs(store: JobStore): number | null {
  const durations: number[] = [];
  for (const id of store.list().reverse()) {
    const state = store.readState(id);
    if (!state?.ok) continue;
    for (const c of [...state.value.captures].reverse()) {
      const took = c.status === "done" && c.page !== FACTS_PAGE && c.startedAt && c.finishedAt ? Date.parse(c.finishedAt) - Date.parse(c.startedAt) : NaN;
      if (Number.isFinite(took) && took >= 0) durations.push(took);
    }
    if (durations.length >= MEAN_OVER) break;
  }
  const last = durations.slice(0, MEAN_OVER);
  return last.length ? last.reduce((a, b) => a + b, 0) / last.length : null;
}

/** How long a waiter will hold its boxes: ⌈captures ÷ boxes⌉ × the mean capture, or why that is not known. */
export function durationOf(store: JobStore, mean: number | null): (waiter: Waiter) => number | string {
  return (waiter) => {
    if (waiter.kind === "maintain") return MAINTAIN_ASSUMED_MS;
    const request = store.readRequest(waiter.id);
    if (!request?.ok || waiter.holder !== holderOf(waiter.id)) return `${waiter.holder}'s length is not known`;
    // A facts read is a wake and a play, not a capture: the capture mean says nothing about it, and a guess from it would read as a promise.
    if (isFactsJob(request.value)) return `${waiter.holder} is a facts job, whose length is not estimated`;
    if (mean === null) return "no capture has completed yet, so how long a job holds its boxes is not known";
    const count = captureCount(request.value);
    // A partial waiter's `want` shrinks as boxes join, and it works on all it asked for.
    const boxes = waiter.partial ? askedBoxes(request.value.boxes) : "named" in waiter.want ? waiter.want.named.length : "count" in waiter.want ? waiter.want.count : null;
    const idleMs = (request.value.idleBefore ?? 0) * 60_000;
    return boxes === null ? `${waiter.holder} asks for every ready box, so how long it holds them is not known` : idleMs + Math.ceil(count / boxes) * mean;
  };
}

export type QueueDeps = { ledger: LeaseLedger; store: JobStore; now: number; fleet: string[] };

/** The estimate for a waiter, from the live ledger. */
export function estimateFor(deps: QueueDeps, waiterId: string): Estimate {
  const read = deps.ledger.live();
  if (!read.ok) return { estimatedStart: null, reason: read.reason };
  const estimate = estimateStart({ ledger: read.ledger, now: deps.now, waiterId, fleet: deps.fleet, durationOf: durationOf(deps.store, meanCaptureMs(deps.store)) });
  const source = namesNoBoxFor(read.ledger.queue.find((w) => w.id === waiterId), deps.store);
  return source === null ? estimate : { estimatedStart: null, reason: `which boxes it takes is decided by ${source}, which has not said yet` };
}

/** The job a `--same-box-as` waiter waits on to learn any box of its own, or null. */
function namesNoBoxFor(waiter: Waiter | undefined, store: JobStore): string | null {
  if (!waiter || !("named" in waiter.want) || waiter.want.named.length) return null;
  const request = store.readRequest(waiter.id);
  return request?.ok ? request.value.sameBoxAs ?? null : null;
}

/** The status also reads the records that keep a box out, to say why each is left out. */
type ViewDeps = QueueDeps & { idleFleet?: () => IdleFleet };

/** Why each box is left out, for a job no box is known to come free for; nothing otherwise. Records that cannot be read are said, never thrown. */
function leftOutOf({ store, idleFleet }: ViewDeps, waiter: Waiter): Pick<QueueView, "leftOut" | "leftOutUnread"> {
  const request = store.readRequest(waiter.id);
  if (!idleFleet || !request?.ok) return {};
  try { return { leftOut: leftOut(request.value, idleFleet(), waiter.cannotUse ?? []) }; } catch (error) { return { leftOutUnread: (error as Error).message }; }
}

/** A queued job's standing: its place, the estimated start, and who it waits on. `null` when the job is not in the queue. */
export function queueViewOf(deps: ViewDeps, jobId: string): QueueView | null {
  const read = deps.ledger.live();
  if (!read.ok) return { place: null, of: 0, estimatedStart: null, estimateReason: read.reason, waitingOn: [] };
  const place = placeOf(read.ledger, jobId);
  if (!place) return null;
  const estimate = estimateFor(deps, jobId);
  const { excluded, waitingOn } = availability(read.ledger, jobId, deps.fleet);
  const waiter = read.ledger.queue.find((w) => w.id === jobId)!;
  const { want } = waiter;
  return {
    ...(estimate.reason === NO_USABLE_BOX ? leftOutOf(deps, waiter) : {}),
    heldBoxes: "named" in want ? want.named.filter((box) => excluded[box]) : [],
    ...place, estimatedStart: estimate.estimatedStart === null ? null : new Date(estimate.estimatedStart).toISOString(), estimateReason: estimate.reason,
    waitingOn,
  };
}
