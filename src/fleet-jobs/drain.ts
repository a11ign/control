/**
 * THE BOXES STAY BOOKED WHILE THE SERVICE DRAINS (A11-1068, docs/fleet-jobs.md, "A restart").
 *
 * A stopping service no longer scans, and the scan is what renews the leases. A capture may run for longer than a lease's grace, so without this another job, or the
 * daily freeze, could take a box the next service is about to resume the job on. It renews from the store and not from the runner's own runs: a run whose captures are
 * done ends while its job still needs its lease.
 */
import type { BoxClaims } from "./claims.ts";
import { UNPLACED } from "./plan.ts";
import type { JobStore } from "./store.ts";
import { isTerminal } from "./types.ts";
import { estimateFinish } from "./view.ts";

export type Renewal = { store: JobStore; claims: Pick<BoxClaims, "renew">; now: () => number; log: (line: string) => void };

/** Renew the lease and the queue place of every unfinished job. One that fails is said, and tried again by the next call. */
export function renewUnfinished({ store, claims, now, log }: Renewal): void {
  for (const id of store.list()) {
    try {
      const state = store.readState(id);
      // A job whose state cannot be read is failed by the next service, and its lease is left to lapse.
      if (state && (!state.ok || isTerminal(state.value.state))) continue;
      // The end on the lease is of the captures its own boxes have, as the runner states it.
      claims.renew(id, state ? estimateFinish(state.value.captures.filter((c) => c.box !== UNPLACED), now()) : null);
    } catch (error) { log(`${id}: the lease was not renewed, and will be tried again: ${(error as Error).message}`); }
  }
}

/** Run `renew` at once and then every `everyMs`, until `work` has ended. */
export async function renewingWhile(work: () => Promise<void>, renew: () => void, everyMs: number): Promise<void> {
  renew();
  const renewing = setInterval(renew, everyMs);
  try { await work(); } finally { clearInterval(renewing); }
}
