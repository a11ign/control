/**
 * A DEPLOY OF NAMED BOXES BOOKS THEM BEFORE IT STARTS (A11-983 for a trial, A11-1094 for a put-back and for our own NVDA). On 2026-12-24 a job was given two boxes while a trial deploy was converging them: the deploy
 * took no lease, and wrote its trial records only once it had ended. So before the unit starts, the deploy takes an exclusive `maintain` lease on every box
 * it names (ADR 0003), and then writes their trial records. The lease keeps a job that is choosing now off the boxes, and keeps another deploy of them out;
 * the records outlast the lease.
 *
 * The lease is taken on the control plane, where the ledger is: this file is also run there, from `/root/control`,
 *
 *     node --import <tsx> src/fleet-leases/deploy-lease.ts take <id> <owner> <ttlMs> <box>[,<box>...]
 *     node --import <tsx> src/fleet-leases/deploy-lease.ts wait <id> <owner> <ttlMs> <box>[,<box>...] <enqueuedAt> <deadline>
 *     node --import <tsx> src/fleet-leases/deploy-lease.ts hold <id> <ttlMs> <box>[,<box>...]
 *     node --import <tsx> src/fleet-leases/deploy-lease.ts release <id>
 *
 * The rest is the operator's half, over the ssh the deploy already has.
 */
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ledgerOnThisHost, tryTake } from "./booking.ts";
import { blockers } from "./grant.ts";
import type { LeaseLedger, Took } from "./ledger.ts";
import { LEASE_GRACE_MS } from "./types.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { CONTROL_TSX_LOADER } from "../fleet-jobs/paths.ts";
import { TrialsKeptChanging, changeTrials } from "../fleet-deploy-runs/trial-records.ts";
import { heldByOthers, withTrials, withWorkerTrials, withoutBoxes } from "../fleet-trials.ts";
import type { TrialRecord } from "../fleet-trials.ts";

const HOLDER_PREFIX = "fleet-deploy:";

/** One run's own id, so that a second deploy for the same owner is refused the boxes of the first, never given them as a renewal. */
export const deployLeaseId = (owner: string, now: number = Date.now(), pid: number = process.pid): string => `${HOLDER_PREFIX}${owner}:${now.toString(36)}-${pid}`;

/** The drift check's `read` takes seconds, so a box held by nothing else is asked for again for this long. */
export const READ_WAIT_MS = 60_000;
const READ_POLL_MS = 2_000;

export type DeployTake = { id: string; owner: string; boxes: string[]; ttlMs: number };

/** Whether every box in the way is held only by readers: the one refusal worth waiting for. */
function onlyReadsInTheWay(ledger: LeaseLedger, heldBy: Record<string, string[]>): boolean {
  const read = ledger.live();
  const held = Object.keys(heldBy);
  return read.ok && held.length > 0 && held.every((box) => blockers(read.ledger, box, "maintain").every((lease) => lease.kind === "read"));
}

/** Every box of the trial, or none. A box a job or a maintenance run holds is never waited for. The queue is not consulted: a waiting job does not stop a trial. */
export async function takeForDeploy(ledger: LeaseLedger, { id, owner, boxes, ttlMs }: DeployTake,
  { waitMs = READ_WAIT_MS, now = Date.now, sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)) }: { waitMs?: number; now?: () => number; sleep?: (ms: number) => Promise<unknown> } = {}): Promise<Took> {
  const until = now() + waitMs;
  for (;;) {
    const took = tryTake(ledger, { id, holder: id, kind: "maintain", label: owner, boxes, ttlMs });
    if (took.taken || now() >= until || !onlyReadsInTheWay(ledger, took.heldBy)) return took;
    await sleep(READ_POLL_MS);
  }
}

/** How long a queue entry lasts unrenewed: a waiter whose command is gone does not keep its turn longer than this. */
export const QUEUE_ENTRY_MS = 60_000;
/**
 * How long one `wait` asks before it answers. The operator's command asks again, so a waiter whose command is gone (ssh leaves it running) ends within
 * this, and its queue entry lapses after `QUEUE_ENTRY_MS` more.
 */
export const WAIT_SLICE_MS = 20_000;
const QUEUE_POLL_MS = 2_000;

export type DeployWait = DeployTake & { enqueuedAt: number; deadline: number };

/**
 * Take the boxes in the lease queue's order (A11-1094): join it, look every 2 s, renew the place at each look, and take all of them when it is this one's
 * turn. At the deadline the entry leaves the queue. Asking again with the same id and `enqueuedAt` (a dropped connection) keeps the place.
 */
export async function waitForDeploy(ledger: LeaseLedger, { id, owner, boxes, ttlMs, enqueuedAt, deadline }: DeployWait,
  { now = Date.now, sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)), until = deadline }:
  { now?: () => number; sleep?: (ms: number) => Promise<unknown>; /** When this one ask ends, the place in the queue kept. */ until?: number } = {}): Promise<Took> {
  for (;;) {
    let took: Took;
    try {
      ledger.enqueue({ id, holder: id, kind: "maintain", label: owner, want: { named: boxes }, enqueuedAt, ttlMs: QUEUE_ENTRY_MS });
      took = ledger.take(id, boxes, { ttlMs });
    } catch (cause) {
      took = { taken: false, heldBy: {}, reason: why(cause) };
    }
    if (took.taken) return took;
    if (now() >= deadline) {
      ledger.releaseAll(id);
      return took;
    }
    if (now() >= until) return took;
    await sleep(QUEUE_POLL_MS);
  }
}

/** A lease a caller already holds (`--lease`), renewed for the deploy and never cut short: it must be a live `maintain` on every box. */
export function holdForDeploy(ledger: LeaseLedger, { id, boxes, ttlMs }: Omit<DeployTake, "owner">, now: number = Date.now()): { held: true; takenAt: number } | { held: false; reason: string } {
  const lease = ledger.leaseOf(id);
  if (!lease) return { held: false, reason: `no live lease ${id}` };
  if (lease.kind !== "maintain") return { held: false, reason: `the lease ${id} is a ${lease.kind} lease, and a deploy runs under a maintain lease` };
  const missing = boxes.filter((box) => !lease.boxes.includes(box));
  if (missing.length) return { held: false, reason: `the lease ${id} does not cover ${missing.join(", ")}` };
  ledger.renew(id, { ttlMs: Math.max(ttlMs, lease.expiresAt - now) });
  return { held: true, takenAt: lease.takenAt };
}

const USAGE = "usage: deploy-lease.ts take <id> <owner> <ttlMs> <box,...> | wait <id> <owner> <ttlMs> <box,...> <enqueuedAt> <deadline> | hold <id> <ttlMs> <box,...> | release <id>";

const answered = (took: Took): string => JSON.stringify(took.taken ? { taken: true, takenAt: took.lease.takenAt } : { taken: false, reason: took.reason });

/** The verbs as they are typed; the answer is one JSON line. */
export async function deployLeaseCommand(ledger: LeaseLedger, argv: string[]): Promise<{ code: number; line: string }> {
  const [verb, id, ...rest] = argv;
  const usage = { code: 2, line: USAGE };
  if (!id) return usage;
  if (verb === "release") {
    ledger.releaseAll(id);
    return { code: 0, line: JSON.stringify({ released: id }) };
  }
  if (verb === "hold") {
    const [ttl, boxes] = rest;
    return Number(ttl) > 0 && boxes ? { code: 0, line: JSON.stringify(holdForDeploy(ledger, { id, ttlMs: Number(ttl), boxes: boxes.split(",") })) } : usage;
  }
  const [owner, ttl, boxes, enqueuedAt, deadline] = rest;
  if (!owner || !(Number(ttl) > 0) || !boxes) return usage;
  const take = { id, owner, boxes: boxes.split(","), ttlMs: Number(ttl) };
  if (verb === "take") return { code: 0, line: answered(await takeForDeploy(ledger, take)) };
  return verb === "wait" && Number(enqueuedAt) > 0 && Number(deadline) > 0
    ? { code: 0, line: answered(await waitForDeploy(ledger, { ...take, enqueuedAt: Number(enqueuedAt), deadline: Number(deadline) }, { until: Date.now() + WAIT_SLICE_MS })) }
    : usage;
}

// ---- the operator's half -----------------------------------------------------------------------------------

const SHELL_WORD = /^[A-Za-z0-9._:,-]+$/;

function planeCommand(args: (string | number)[]): string {
  const unsafe = args.map(String).filter((arg) => !SHELL_WORD.test(arg));
  if (unsafe.length) throw new Error(`may not reach a shell: ${unsafe.join(" ")}`);
  return `cd ${CONTROL_PLANE_CHECKOUT_PATH} && /usr/bin/node --import ${CONTROL_TSX_LOADER} src/fleet-leases/deploy-lease.ts ${args.join(" ")}`;
}

export const takeCommand = ({ id, owner, boxes, ttlMs }: DeployTake): string => planeCommand(["take", id, owner, ttlMs, boxes.join(",")]);
export const waitCommand = ({ id, owner, boxes, ttlMs, enqueuedAt, deadline }: DeployWait): string =>
  planeCommand(["wait", id, owner, ttlMs, boxes.join(","), enqueuedAt, deadline]);
export const holdCommand = ({ id, boxes, ttlMs }: Omit<DeployTake, "owner">): string => planeCommand(["hold", id, ttlMs, boxes.join(",")]);
export const releaseCommand = (id: string): string => planeCommand(["release", id]);

type Transport = (command: string, options?: { capture?: boolean; timeoutMs?: number }) => unknown;

const why = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

/** Let the deploy's boxes go. A release that fails is said, and never changes how the run ends: the lease lapses by itself. */
export function releaseDeployLease(id: string, remote: Transport, say: (line: string) => void = (line) => process.stderr.write(line)): void {
  try { remote(releaseCommand(id), { capture: true }); } catch (cause) {
    say(`  the lease on the deploy's boxes was NOT released (${why(cause)}): it lapses by itself.\n`);
  }
}

export type LeaseAnswer = { ok: true; takenAt: number } | { ok: false; reason: string };

type Said = { taken?: boolean; held?: boolean; takenAt?: number; reason?: string };

function ask(command: string, remote: Transport, options: { timeoutMs?: number } = {}): LeaseAnswer {
  const said = JSON.parse(String(remote(command, { capture: true, ...options }))) as Said;
  return said.taken || said.held ? { ok: true, takenAt: said.takenAt ?? Date.now() } : { ok: false, reason: said.reason ?? "the control plane refused it, with no reason" };
}

const couldNotAsk = (cause: unknown): LeaseAnswer => ({ ok: false, reason: `the control plane could not be asked (${why(cause)}). Could not ask is not may proceed.` });

/** Every box, or none, now. */
export function takeOverSsh(take: DeployTake, remote: Transport): LeaseAnswer {
  try {
    return ask(takeCommand(take), remote);
  } catch (cause) {
    // The take may have landed before the answer was lost.
    releaseDeployLease(take.id, remote);
    return couldNotAsk(cause);
  }
}

/** The caller's own lease (`--lease`). It is not released on any answer: it is the caller's. */
export function holdOverSsh(take: Omit<DeployTake, "owner">, remote: Transport): LeaseAnswer {
  try {
    return ask(holdCommand(take), remote);
  } catch (cause) {
    return couldNotAsk(cause);
  }
}

/** Over what the queue command may take beyond its own deadline: ssh's connect, and node starting there. */
const WAIT_MARGIN_MS = 60_000;

/** Join the queue and wait there. A dropped connection asks again with the same id, so the place is kept, until the deadline. */
export async function waitOverSsh(wait: DeployWait, remote: Transport,
  { now = Date.now, sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)) }: { now?: () => number; sleep?: (ms: number) => Promise<unknown> } = {}): Promise<LeaseAnswer> {
  for (;;) {
    try {
      const answer = ask(waitCommand(wait), remote, { timeoutMs: WAIT_SLICE_MS + WAIT_MARGIN_MS });
      if (answer.ok || now() >= wait.deadline) return answer;
      await sleep(QUEUE_POLL_MS);
    } catch (cause) {
      if (now() >= wait.deadline) {
        releaseDeployLease(wait.id, remote);
        return couldNotAsk(cause);
      }
      await sleep(QUEUE_POLL_MS);
    }
  }
}

export type RecordBooking =
  /** Written. `restore` puts the records of the run's boxes back as they were, for a unit that did not start. */
  | { ok: true; restore: () => void }
  /** Nothing was written. `status` is what the command exits with. */
  | { ok: false; status: 1 | 2; message: string };

/** A box that another ticket holds: said with its holder, and nothing is written. */
export class HeldByAnother extends Error {}

/** The records of a worker trial over the standing ones. A box that carries ANOTHER ticket's own NVDA is refused: the trial would take its record. */
export function trialChange(records: TrialRecord[]): (standing: TrialRecord[]) => TrialRecord[] {
  return (standing) => {
    for (const { box, owner } of records) {
      const others = heldByOthers(standing, [box], owner, (record) => record.ownNvda !== undefined);
      if (others.length) throw new HeldByAnother(`${others.join(", ")} carries another ticket's own NVDA`);
    }
    return withWorkerTrials(standing, records);
  };
}

/** `changeTrials`, where a file that cannot be read is an error: a booking never writes over one. */
function changeRecords(remote: Transport, change: (records: TrialRecord[]) => TrialRecord[]): void {
  const read = changeTrials(remote, change);
  if ("unreadable" in read) throw new Error(`${read.unreadable}. Fix the file, then re-run`);
}

/** The records of `boxes` as `previous` had them, every other box's as it stands now. */
function restoreRecords(previous: TrialRecord[], boxes: string[], remote: Transport): void {
  const before = previous.filter((record) => boxes.includes(record.box));
  changeRecords(remote, (records) => withTrials(withoutBoxes(records, boxes), before));
}

/** Change the records of `boxes`, under the lease and before the play, so that a dead operator still leaves them. */
export function bookRecords({ boxes, change, remote }: { boxes: string[]; change: (standing: TrialRecord[]) => TrialRecord[]; remote: Transport }): RecordBooking {
  let previous: TrialRecord[] | null = null;
  const restore = (): void => {
    // Before the records were read, none was written.
    try { if (previous !== null) restoreRecords(previous, boxes, remote); } catch (cause) {
      process.stderr.write(`  the trial records of ${boxes.join(", ")} were NOT put back as they were (${why(cause)}): a deploy without --trial clears them.\n`);
    }
  };
  try {
    changeRecords(remote, (standing) => {
      previous = standing;
      return change(standing);
    });
  } catch (cause) {
    if (cause instanceof HeldByAnother) return { ok: false, status: 2, message: `${cause.message}. Nothing was started.` };
    // A write whose answer was lost may have landed; one that was refused every time did not, so there is nothing to put back.
    if (cause instanceof TrialsKeptChanging) previous = null;
    restore();
    return { ok: false, status: 1, message: `the records of ${boxes.join(", ")} could not be written: ${why(cause)}. Nothing was started.` };
  }
  return { ok: true, restore };
}

/** The lease of a deploy that runs: as long as it is watched, and the usual grace. It is renewed just before the play starts, and not during it. */
export const deployLeaseTtlMs = (followBudgetMs: number): number => followBudgetMs + LEASE_GRACE_MS;

/** Box -> who holds it, from `lease-list`'s answer: every lease but a `read`, which a deploy waits out. */
export function leasedBoxes(listing: string): Record<string, string> {
  const { leases } = JSON.parse(listing) as { leases: { holder: string; kind: string; boxes: string[] }[] };
  const held: Record<string, string[]> = {};
  for (const lease of leases.filter((entry) => entry.kind !== "read")) for (const box of lease.boxes) held[box] = [...(held[box] ?? []), lease.holder];
  return Object.fromEntries(Object.entries(held).map(([box, holders]) => [box, holders.join(", ")]));
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  const { code, line } = await deployLeaseCommand(ledgerOnThisHost(), process.argv.slice(2));
  process.stdout.write(`${line}\n`);
  process.exitCode = code;
}
