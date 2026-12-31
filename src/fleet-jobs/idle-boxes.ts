/**
 * WHICH BOXES STAND IDLE WHILE JOBS WAIT, AND WHY (A11-1065), for `fleet job list`. An idle box is one in the inventory under no live `capture` or
 * `maintain` lease. A job waits when it has an entry in the ledger's queue: a queued one, or a running one that still wants boxes. No box is asked
 * anything, so a box that is busy or warming is not told apart from a ready one.
 */
import { parkedWords } from "../fleet-parked.ts";
import type { Parked } from "../fleet-parked.ts";
import { workerTrialsOf } from "../fleet-trials.ts";
import type { TrialRecord, TrialsRead } from "../fleet-trials.ts";
import { availability, inOrder, mayUse } from "../fleet-leases/grant.ts";
import type { Availability } from "../fleet-leases/grant.ts";
import type { LeaseLedger } from "../fleet-leases/ledger.ts";
import type { Ledger, Waiter } from "../fleet-leases/types.ts";
import { holderOf } from "./claims.ts";
import type { JobStore } from "./store.ts";
import { isFactsJob, isTerminal } from "./types.ts";
import type { JobRequest } from "./types.ts";

/** The inventory, and what keeps a box out of capture. */
export type IdleFleet = { boxes: { name: string; parked?: Parked }[]; drifting: Record<string, string>; trials: TrialRecord[] };

export type IdleInputs = IdleFleet & {
  /** The ledger as it stands now, without the entries of jobs that are cancelled or have ended. */
  ledger: Ledger;
  /** The request of each job that waits, by its ID. */
  requests: ReadonlyMap<string, JobRequest>;
  /** The boxes each running one has had and not dropped, by its ID. */
  had: ReadonlyMap<string, readonly string[]>;
};

type Box = IdleFleet["boxes"][number];

/** The worker trials of the records as they were read: a box that carries only our own NVDA takes any job (A11-1094). Trial records that cannot be read are not proof that no box is on trial, so they are not taken as none. */
export function idleFleetOf(boxes: IdleFleet["boxes"], drifting: IdleFleet["drifting"], read: TrialsRead): IdleFleet {
  const trials = workerTrialsOf(read);
  if ("unreadable" in trials) throw new Error(trials.unreadable);
  return { boxes, drifting, trials: trials.records };
}

const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const idleBoxes = (n: number): string => `${counted(n, "box is", "boxes are")} idle`;
const byNumber = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });

/** What keeps a box out of capture, or null when nothing does. */
function unfitReason({ name, parked }: Box, { drifting, trials }: IdleFleet): string | null {
  if (parked) return parkedWords(parked);
  if (drifting[name]) return drifting[name]!;
  const trial = trials.find((record) => record.box === name);
  return trial ? `on ${trial.owner}'s trial of ${trial.release} since ${trial.startedAt}` : null;
}

/**
 * Why the service would not give this job the box, or null when it would. No job is given a parked one, and a facts job is not held to the manifest. A
 * trial job is held to its release instead: its named boxes are its own, and a count or `ready` takes only a box the trial records say carries that code.
 */
export function notGivenReason(request: JobRequest, box: Box, inputs: IdleFleet): string | null {
  if (box.parked) return parkedWords(box.parked);
  if (isFactsJob(request)) return null;
  const { trial, boxes } = request;
  if (!trial) return unfitReason(box, inputs);
  const carries = boxes.kind === "named" || inputs.trials.some((record) => record.box === box.name && record.code === trial.code);
  return carries ? null : `no trial record puts ${trial.package}@${trial.version} on it`;
}

export const wouldBeGiven = (request: JobRequest, box: Box, inputs: IdleFleet): boolean => notGivenReason(request, box, inputs) === null;

/** The first in the queue that could have the box: a waiting job, or a scheduled `maintain`, which a box out of capture is nothing to. */
function firstInLine(box: Box, inputs: IdleInputs): Waiter | undefined {
  return inOrder(inputs.ledger.queue).find((w) => {
    const request = inputs.requests.get(w.id);
    return mayUse(w, box.name) && (request ? wouldBeGiven(request, box, inputs) : unfitReason(box, inputs) === null);
  });
}

const heldWords = (boxes: string[], excluded: Availability["excluded"]): string =>
  boxes.map((box) => `${box}, held by ${excluded[box]!.join(", ")}`).join("; ");

type Standing = { waiter: Waiter; excluded: Availability["excluded"]; inputs: IdleInputs; idle: Box[] };

/** How many idle boxes an all-or-nothing count job could take now. */
const freeFor = ({ waiter, excluded, inputs, idle }: Standing): number =>
  idle.filter((box) => !excluded[box.name] && wouldBeGiven(inputs.requests.get(waiter.id)!, box, inputs)).length;

/** Why a job that must have its boxes together does not have them, or null when nothing of the booking keeps it from them. */
function shortWords(standing: Standing): string | null {
  const { waiter: { want, partial }, excluded } = standing;
  if (partial) return null;
  if ("named" in want) {
    const held = want.named.filter((box) => excluded[box]);
    return held.length ? `needs all ${want.named.length} of its boxes at once and waits for ${heldWords(held, excluded)}` : null;
  }
  const held = Object.keys(excluded).filter((box) => mayUse(standing.waiter, box));
  // The service starts a `ready` job on what is ready, and a short count on what it got when nothing is held.
  if ("ready" in want || !held.length) return null;
  const free = freeFor(standing);
  return free < want.count ? `needs all ${want.count} boxes at once and ${counted(free, "is", "are")} free; waits for ${heldWords(held, excluded)}` : null;
}

/** What the first in line for some idle boxes is waiting for. */
function whyNotTaken(waiter: Waiter, boxes: Box[], inputs: IdleInputs, idle: Box[]): string {
  const request = inputs.requests.get(waiter.id);
  const names = boxes.map((box) => box.name).join(", ");
  if (!request) return `${waiter.holder} is ahead of the jobs for ${names}`;
  const who = `${waiter.id} (${request.label})`;
  const { grantable, excluded, reason } = availability(inputs.ledger, waiter.id);
  const short = shortWords({ waiter, excluded, inputs, idle });
  if (short) return `${who} ${short}`;
  if (!grantable) return `${who} waits: ${reason}`;
  return `${who} is first in line for ${names} and has not taken a box yet: the service wakes and checks a box before it takes it`;
}

/** The lines for the idle boxes that a job waiting in the queue could use. */
function heldBackLines(firsts: Map<Waiter, Box[]>, inputs: IdleInputs, idle: Box[]): string[] {
  const boxes = [...firsts.values()].flat().map((box) => box.name).sort(byNumber);
  if (!boxes.length) return [];
  const jobs = counted(inputs.requests.size, "job waits", "jobs wait");
  const reasons = [...firsts].map(([waiter, held]) => {
    const why = whyNotTaken(waiter, held, inputs, idle);
    return firsts.size > 1 ? `${why} (this holds back ${held.map((box) => box.name).join(", ")})` : why;
  });
  return [`${idleBoxes(boxes.length)} while ${jobs}: ${boxes.join(", ")}`, ...reasons];
}

/** The reasons a waiting job does not ask for a box, in the order a line gives them. */
const PASSED_OVER = ["name other boxes", "have had", "could not use"] as const;

function passedOver(waiter: Waiter, box: string, inputs: IdleInputs): (typeof PASSED_OVER)[number] {
  const { boxes, sameBoxAs } = inputs.requests.get(waiter.id)!;
  // A follower takes a box it has had again when it has work there, so one it does not ask for is only one it has none on.
  if (sameBoxAs !== undefined) return "name other boxes";
  if (inputs.had.get(waiter.id)?.includes(box)) return "have had";
  return boxes.kind === "named" && !boxes.names.includes(box) ? "name other boxes" : "could not use";
}

/** Why no waiting job asks for a box, ending in the pronoun `them` where a reason needs one. */
function whyUnwanted(box: string, inputs: IdleInputs, them: "it" | "them"): string {
  const found = new Set(inputs.ledger.queue.filter((w) => inputs.requests.has(w.id)).map((w) => passedOver(w, box, inputs)));
  return PASSED_OVER.filter((why) => found.has(why)).map((why) => why === "name other boxes" ? why : `${why} ${them}`).join(", or ");
}

/** The idle boxes that no waiting job asks for, one line for each reason. */
function unwantedLines(boxes: Box[], inputs: IdleInputs): string[] {
  const byWhy = new Map<string, string[]>();
  for (const { name } of boxes) {
    const why = whyUnwanted(name, inputs, "it");
    byWhy.set(why, [...(byWhy.get(why) ?? []), name]);
  }
  return [...byWhy.values()].map((names) => {
    const them = names.length === 1 ? "it" : "them";
    return `${idleBoxes(names.length)} and no waiting job can use ${them}: ${names.join(", ")} (the waiting jobs ${whyUnwanted(names[0]!, inputs, them)})`;
  });
}

/** One line or more when boxes are idle while jobs wait, and none otherwise. PURE. */
export function idleBoxLines(inputs: IdleInputs): string[] {
  if (!inputs.requests.size) return [];
  const taken = new Set(inputs.ledger.leases.filter((lease) => lease.kind !== "read").flatMap((lease) => lease.boxes));
  const idle = inputs.boxes.filter((box) => !taken.has(box.name)).sort((a, b) => byNumber(a.name, b.name));
  const firsts = new Map<Waiter, Box[]>();
  const unwanted: Box[] = [];
  const outOfCapture: string[] = [];
  for (const box of idle) {
    const first = firstInLine(box, inputs);
    if (first) { firsts.set(first, [...(firsts.get(first) ?? []), box]); continue; }
    const unfit = unfitReason(box, inputs);
    if (unfit) outOfCapture.push(`${box.name} is idle and out of capture: ${unfit}`);
    else unwanted.push(box);
  }
  return [...heldBackLines(firsts, inputs, idle), ...unwantedLines(unwanted, inputs), ...outOfCapture];
}

/** The request of a fleet job's queue entry, when the job still waits: one cancelled or ended is only waiting to be let go. */
function waitingRequest(store: JobStore, { id }: Waiter): JobRequest | null {
  if (store.isCancelled(id)) return null;
  const state = store.readState(id);
  if (state?.ok && isTerminal(state.value.state)) return null;
  const request = store.readRequest(id);
  return request?.ok ? request.value : null;
}

function hadBy(store: JobStore, id: string): string[] {
  const state = store.readState(id);
  if (!state?.ok) return [];
  const { boxes, dropped } = state.value;
  return boxes.filter((box) => !dropped.some((d) => d.box === box));
}

export type IdleSources = { ledger: LeaseLedger; store: JobStore; fleet: () => IdleFleet };

function linesFrom({ ledger, store, fleet }: IdleSources): string[] {
  const read = ledger.live();
  if (!read.ok) throw new Error(read.reason);
  const requests = new Map<string, JobRequest>();
  const had = new Map<string, string[]>();
  const queue = read.ledger.queue.filter((w) => {
    if (w.holder !== holderOf(w.id)) return true;
    const request = waitingRequest(store, w);
    if (request) {
      requests.set(w.id, request);
      had.set(w.id, hadBy(store, w.id));
    }
    return request !== null;
  });
  // With no job waiting nothing is said, and the fleet is not read.
  return requests.size ? idleBoxLines({ ...fleet(), ledger: { ...read.ledger, queue }, requests, had }) : [];
}

/** What `fleet job list` adds on stderr: the lines, or one that says why they cannot be told. It never throws, since the jobs are listed either way. */
export function idleBoxNotes(sources: IdleSources): string {
  try { return linesFrom(sources).map((line) => `${line}\n`).join(""); } catch (error) {
    return `whether boxes are idle while jobs wait cannot be told: ${(error as Error).message}\n`;
  }
}
