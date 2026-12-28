/**
 * A TRIAL DEPLOY BOOKS ITS BOXES BEFORE IT STARTS (A11-983). On 2026-12-24 a job was given two boxes while a trial deploy was converging them: the deploy
 * took no lease, and wrote its trial records only once it had ended. So before the unit starts, the deploy takes an exclusive `maintain` lease on every box
 * it names (ADR 0003), and then writes their trial records. The lease keeps a job that is choosing now off the boxes; the records outlast the lease.
 *
 * The lease is taken on the control plane, where the ledger is: this file is also run there, from `/root/control`,
 *
 *     node --import <tsx> src/fleet-leases/deploy-lease.ts take <id> <owner> <ttlMs> <box>[,<box>...]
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
import { withTrials, withoutBoxes } from "../fleet-trials.ts";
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

/** `take` and `release` as they are typed; the answer is one JSON line. */
export async function deployLeaseCommand(ledger: LeaseLedger, argv: string[]): Promise<{ code: number; line: string }> {
  const [verb, id, owner, ttl, boxes] = argv;
  if (verb === "release" && id) {
    ledger.releaseAll(id);
    return { code: 0, line: JSON.stringify({ released: id }) };
  }
  if (verb !== "take" || !id || !owner || !(Number(ttl) > 0) || !boxes) return { code: 2, line: "usage: deploy-lease.ts take <id> <owner> <ttlMs> <box,...> | release <id>" };
  const took = await takeForDeploy(ledger, { id, owner, boxes: boxes.split(","), ttlMs: Number(ttl) });
  return { code: 0, line: JSON.stringify(took.taken ? { taken: true } : { taken: false, reason: took.reason }) };
}

// ---- the operator's half -----------------------------------------------------------------------------------

const SHELL_WORD = /^[A-Za-z0-9._:,-]+$/;

function planeCommand(args: (string | number)[]): string {
  const unsafe = args.map(String).filter((arg) => !SHELL_WORD.test(arg));
  if (unsafe.length) throw new Error(`may not reach a shell: ${unsafe.join(" ")}`);
  return `cd ${CONTROL_PLANE_CHECKOUT_PATH} && /usr/bin/node --import ${CONTROL_TSX_LOADER} src/fleet-leases/deploy-lease.ts ${args.join(" ")}`;
}

export const takeCommand = ({ id, owner, boxes, ttlMs }: DeployTake): string => planeCommand(["take", id, owner, ttlMs, boxes.join(",")]);
export const releaseCommand = (id: string): string => planeCommand(["release", id]);

type Transport = (command: string, options?: { capture?: boolean }) => unknown;

const why = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

/** Let the deploy's boxes go. A release that fails is said, and never changes how the run ends: the lease lapses by itself. */
export function releaseDeployLease(id: string, remote: Transport, say: (line: string) => void = (line) => process.stderr.write(line)): void {
  try { remote(releaseCommand(id), { capture: true }); } catch (cause) {
    say(`  the lease on the trial's boxes was NOT released (${why(cause)}): it lapses by itself.\n`);
  }
}

export type TrialBooking =
  /** Booked. `restore` puts the records back as they were and lets the lease go, for a unit that did not start. */
  | { ok: true; restore: () => void }
  /** Nothing was started. `status` is what the command exits with. */
  | { ok: false; status: 1 | 2; message: string };

function takeOverSsh(take: DeployTake, remote: Transport): string | null {
  try {
    const answer = JSON.parse(String(remote(takeCommand(take), { capture: true }))) as { taken?: boolean; reason?: string };
    return answer.taken ? null : answer.reason ?? "the control plane refused it, with no reason";
  } catch (cause) {
    // The take may have landed before the answer was lost.
    releaseDeployLease(take.id, remote);
    return `the control plane could not be asked (${why(cause)}). Could not ask is not may proceed.`;
  }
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

/** The lease, then the records: one per box the trial names, written before the play so that a dead operator still leaves them. */
export function bookTrialBoxes({ take, records, remote }: { take: DeployTake; records: TrialRecord[]; remote: Transport }): TrialBooking {
  const refusal = takeOverSsh(take, remote);
  if (refusal !== null) return { ok: false, status: 2, message: `the boxes could not all be leased: ${refusal}. Nothing was started.` };
  let previous: TrialRecord[] | null = null;
  const undo = (): void => {
    // Before the records were read, none was written.
    try { if (previous !== null) restoreRecords(previous, take.boxes, remote); } catch (cause) {
      process.stderr.write(`  the trial records of ${take.boxes.join(", ")} were NOT put back as they were (${why(cause)}): a deploy without --trial clears them.\n`);
    }
    releaseDeployLease(take.id, remote);
  };
  try {
    changeRecords(remote, (standing) => {
      previous = standing;
      return withTrials(standing, records);
    });
  } catch (cause) {
    // A write whose answer was lost may have landed; one that was refused every time did not, so there is nothing to put back.
    if (cause instanceof TrialsKeptChanging) previous = null;
    undo();
    return { ok: false, status: 1, message: `the trial of ${take.boxes.join(", ")} could not be recorded: ${why(cause)}. Nothing was started.` };
  }
  return { ok: true, restore: undo };
}

/** The default lease: as long as the deploy is watched, and the usual grace. It is not renewed. */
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
