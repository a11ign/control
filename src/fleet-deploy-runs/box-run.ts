/**
 * WHAT A RUN HOLDS BEFORE IT STARTS (A11-1094, ADR 0006). A run of named boxes leases every box (all or none) and then claims them in the fleet lock; a
 * run over the whole fleet claims the fleet. The lease decides between two runs of named boxes, the claim between those and a fleet run. With `--wait`,
 * what refuses is asked again until the deadline.
 */
import { boxDeployUnit } from "../fleet-play-unit.ts";
import { LEASE_GRACE_MS } from "../fleet-leases/types.ts";
import { holdOverSsh, releaseDeployLease, takeOverSsh, waitOverSsh, type LeaseAnswer } from "../fleet-leases/deploy-lease.ts";

/** The plays that book the boxes `--limit` names. Every other run that claims is a fleet run, with `--limit` or without. */
export const BOX_PLAYBOOKS = ["deploy.yml", "own-nvda.yml"];

const WHOLE_FLEET = "a11y_workers";

/** The boxes a run books, or null for a fleet run or a play that books none. */
export const bookedBoxes = (chosen: string, limitFlag: string | undefined): string[] | null =>
  BOX_PLAYBOOKS.includes(chosen) && limitFlag !== undefined && limitFlag !== WHOLE_FLEET ? limitFlag.split(",") : null;

/** This run's own unit: a run id, not the box names, so that a second deploy of the same boxes does not overwrite the run still to be recorded. */
export const runUnit = (now: number = Date.now(), pid: number = process.pid): string => boxDeployUnit(`${now.toString(36)}-${pid}`);

export const MAX_WAIT_MINUTES = 240;
const WAIT_FLAG = "--wait";

/** `--wait=<minutes>` or `--wait <minutes>`, a whole number from 1 to 240; null when not given. */
export function parseWaitFlag(argv: string[]): { minutes: number | null } | { refusal: string } {
  const at = argv.findIndex((arg) => arg === WAIT_FLAG || arg.startsWith(`${WAIT_FLAG}=`));
  if (at < 0) return { minutes: null };
  const text = argv[at] === WAIT_FLAG ? argv[at + 1] ?? "" : argv[at]!.slice(WAIT_FLAG.length + 1);
  const minutes = /^[0-9]+$/.test(text) ? Number(text) : 0;
  return minutes >= 1 && minutes <= MAX_WAIT_MINUTES ? { minutes } : { refusal: `refusing ${WAIT_FLAG} ${text}: a whole number of minutes, from 1 to ${MAX_WAIT_MINUTES}.` };
}

export const WAIT_POLL_MS = 5_000;

export type Clockwork = { now: () => number; sleep: (ms: number) => Promise<unknown> };

/** An attempt that something else is in the way of. */
export type Blocked = { blocked: string };

export const isBlocked = (answer: unknown): answer is Blocked => typeof answer === "object" && answer !== null && "blocked" in answer;

/** Ask until nothing is in the way. Without a deadline it asks once. The last refusal is the answer at the deadline. */
export async function untilClear<T>(attempt: () => T | Blocked | Promise<T | Blocked>, deadline: number | null, { now, sleep }: Clockwork): Promise<T | Blocked> {
  for (;;) {
    const answer = await attempt();
    if (!isBlocked(answer) || deadline === null || now() >= deadline) return answer;
    await sleep(WAIT_POLL_MS);
  }
}

type Remote = (command: string, options?: { capture?: boolean; timeoutMs?: number }) => unknown;

export type BoxLease = {
  id: string;
  takenAt: number;
  /** Push it out for `ttlMs` from now; a lease that is gone, or can not be renewed, is the reason why. */
  renew: (ttlMs: number) => string | null;
  /** Let it go. A caller's own lease (`--lease`) stays: it is the caller's. */
  release: () => void;
};

export type LeaseAsk = {
  boxes: string[];
  /** The id a new lease is taken under, named by the caller so that it can give the lease back before this answers. */
  id: string;
  /** The ticket the boxes are booked for, or `put-back`. */
  owner: string;
  /** `--lease=<id>`: the caller's lease, which covers the boxes. */
  lease: string | undefined;
  deadline: number | null;
  ttlMs: number;
};

/** The lease on every box, waited for in the lease queue when a box is held and there is a deadline; or who holds them. */
export async function leaseBoxes({ boxes, id, owner, lease, deadline, ttlMs }: LeaseAsk, remote: Remote, clock: Clockwork): Promise<BoxLease | Blocked> {
  const answer = lease === undefined ? await takeOrWait({ id, owner, boxes, ttlMs, deadline }, remote, clock) : holdOverSsh({ id, boxes, ttlMs }, remote);
  if (!answer.ok) return { blocked: `the boxes could not all be leased: ${answer.reason}` };
  return {
    id,
    takenAt: answer.takenAt,
    renew: (renewFor) => {
      const held = holdOverSsh({ id, boxes, ttlMs: renewFor }, remote);
      return held.ok ? null : held.reason;
    },
    release: () => { if (lease === undefined) releaseDeployLease(id, remote); },
  };
}

async function takeOrWait({ id, owner, boxes, ttlMs, deadline }: { id: string; owner: string; boxes: string[]; ttlMs: number; deadline: number | null },
  remote: Remote, clock: Clockwork): Promise<LeaseAnswer> {
  const now = takeOverSsh({ id, owner, boxes, ttlMs }, remote);
  if (now.ok || deadline === null) return now;
  // Taken from the queue with the short lease: were this command gone by then, the boxes are free again in minutes.
  return waitOverSsh({ id, owner, boxes, ttlMs: LEASE_GRACE_MS, enqueuedAt: clock.now(), deadline }, remote, clock);
}

/** The line the after-merge check reads: when the boxes were given, and when the play on them started. */
export function givenAndStartedLine(takenAt: number, startedAt: number): string {
  const iso = (ms: number): string => new Date(ms).toISOString();
  return `  box given ${iso(takenAt)}, deploy started ${iso(startedAt)} (${Math.max(0, Math.round((startedAt - takenAt) / 1000))} s)\n`;
}

/** When the unit's play started, as systemd says it; `fallback` when it does not. */
export function unitStartedAt(unit: string, remote: Remote, fallback: number): number {
  try {
    const said = /^@([0-9]+)/.exec(String(remote(`systemctl show --timestamp=unix -p ExecMainStartTimestamp --value ${unit}`, { capture: true })).trim());
    return said ? Number(said[1]) * 1000 : fallback;
  } catch {
    return fallback;
  }
}
