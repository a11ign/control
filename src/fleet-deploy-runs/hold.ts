/**
 * WHAT ONE RUN HOLDS, AND HOW IT GIVES IT BACK (A11-1094): the lease on its boxes and its claim in the fleet lock, taken in that order, renewed while
 * something else is waited for, and returned by whatever refuses or throws before the unit starts. `fleet-playbook.ts` decides what is written between.
 */
import { deployLeaseId, deployLeaseTtlMs, releaseDeployLease } from "../fleet-leases/deploy-lease.ts";
import { LEASE_GRACE_MS } from "../fleet-leases/types.ts";
import { playUnitName } from "../fleet-play-unit.ts";
import type { GatedRun, GatedRunDeps } from "../fleet-playbook.ts";
import { bookedBoxes, isBlocked, leaseBoxes, runUnit, untilClear, type Blocked, type BoxLease, type Clockwork } from "./box-run.ts";

type Remote = (command: string, options?: { capture?: boolean; showStderr?: boolean; timeoutMs?: number }) => unknown;

/** A fleet run that waits renews its waiting claim at each look; it lapses by itself this long after the last. */
const WAITING_CLAIM_MS = 90_000;

/** One run's hold on its boxes, or on the fleet, with how to ask for it again while something else is waited for. */
export type Hold = {
  boxes: string[] | null; unit: string; deadline: number | null; lease: BoxLease | null;
  /** Renew the lease and the claim, or what is in the way of them. */
  renew: () => Blocked | null;
  /** Give back what is held, when nothing was started. */
  release: (graceMs?: number) => void;
};

export type HoldIo = Clockwork & { remote: Remote; claim: GatedRunDeps["claim"]; endLock: GatedRunDeps["endLock"];
  /** A11-1163: told how to give back what is taken, or queued for, while this still waits: a signal would otherwise leave it. */
  onStop: (undo: () => void) => void };

/** Who the boxes are booked for: the trial's owner, the own-NVDA run's, or the put-back. */
const bookingOwner = ({ trial, ownNvda }: GatedRun): string => trial?.owner ?? ownNvda?.owner ?? "put-back";

/** The claim on the boxes or the fleet, asked once. A fleet run that waits first says so, which keeps new deploys of named boxes out. */
function claimOnce(run: GatedRun, { boxes, unit, deadline }: Pick<Hold, "boxes" | "unit" | "deadline">, claim: GatedRunDeps["claim"]): Blocked | { notice: string | null } {
  const { chosen, followBudgetMs } = run;
  const waits = boxes === null && deadline !== null;
  if (waits) {
    const waiting = claim({ chosen, followBudgetMs: WAITING_CLAIM_MS, claim: { waiting: true } });
    if (waiting.refusal) return { blocked: waiting.refusal };
  }
  const said = claim({ chosen, followBudgetMs, claim: { ...(boxes ? { boxes, unit } : { unit }), ...(waits ? { idle: true } : {}) } });
  return said.refusal ? { blocked: said.refusal } : { notice: said.notice };
}

/** The lease on every box, then the claim: the order keeps a deploy that waits for a box from holding up a fleet run. */
export async function holdRun(run: GatedRun, io: HoldIo): Promise<Hold | Blocked> {
  const boxes = bookedBoxes(run.chosen, run.limitFlag);
  const unit = boxes ? runUnit() : playUnitName(run.chosen);
  const deadline = run.waitMinutes ? io.now() + run.waitMinutes * 60_000 : null;
  const id = run.lease ?? deployLeaseId(bookingOwner(run));
  io.onStop(() => {
    // Also a place in the lease queue. A caller's own lease is the caller's.
    if (boxes && run.lease === undefined) releaseDeployLease(id, io.remote);
    if (!boxes && deadline !== null) io.endLock(run.chosen, io.remote, 0);
  });
  const taken = boxes ? await leaseBoxes({ boxes, id, owner: bookingOwner(run), lease: run.lease, deadline, ttlMs: deployLeaseTtlMs(run.followBudgetMs) }, io.remote, io) : null;
  if (isBlocked(taken)) return taken;
  const at = { boxes, unit, deadline };
  const lost = (why: string): Blocked => ({ blocked: `the lease on the boxes is gone: ${why}` });
  const renewLease = (): Blocked | null => {
    const why = taken?.renew(LEASE_GRACE_MS);
    return why ? lost(why) : null;
  };
  const claimAgain = () => renewLease() ?? claimOnce(run, at, io.claim);
  const claimed = await untilClear(claimAgain, deadline, io).catch((error: unknown) => {
    taken?.release();
    throw error;
  });
  if (isBlocked(claimed)) {
    taken?.release();
    if (!boxes && deadline !== null) io.endLock(run.chosen, io.remote, 0);
    return claimed;
  }
  if (claimed.notice) process.stdout.write(claimed.notice);
  return { ...at, lease: taken,
    renew: () => {
      const again = claimAgain();
      return isBlocked(again) ? again : null;
    },
    release: (graceMs) => {
      io.endLock(run.chosen, io.remote, graceMs);
      taken?.release();
    } };
}

/** Run `undo` if the process exits while it is armed: the gates after a booking refuse by exiting. */
function undoOnExit(undo: () => void): () => void {
  process.once("exit", undo);
  return () => { process.removeListener("exit", undo); };
}

/** What a run has taken before its unit starts, given back by `undo`, and on an exit until `disarm`: from the start on, the start's own failures decide. */
export function takenBy(held: Hold) {
  const disarm = undoOnExit(() => held.release());
  let undone = false;
  const taken = {
    disarm,
    records: null as { restore: () => void } | null,
    undo: (graceMs?: number): void => {
      if (undone) return;
      undone = true;
      disarm();
      taken.records?.restore();
      held.release(graceMs);
    },
  };
  return taken;
}

export function refuseBlocked(run: GatedRun, { blocked }: Blocked, exit: (status: number) => never): never {
  const why = blocked.startsWith("REFUSING") ? blocked : `REFUSING ${run.chosen}: ${blocked}.`;
  process.stderr.write(`\n  ${why} Nothing was started.${run.waitMinutes ? ` Waited ${run.waitMinutes} min.` : ""}\n`);
  return exit(2);
}
