/**
 * WHICH IDLE TRIAL BOX TO ASK ITS HOLDER FOR, AND WHICH TRIAL MAY END (A11-1092). PURE: the trials, the leases, the jobs, the boxes, the record and the time
 * come in, and the record as it should be goes out. The caller makes no call here when any of them could not be read.
 *
 * A trial box is IDLE when it has no `capture` or `maintain` lease, no capture under way, no job waiting that names it, and no job of its holder waiting that
 * would be given it (`wouldBeGiven`). Free boxes are counted first, and only as many idle boxes are asked for as the waiting tickets still lack, oldest wait
 * first and longest idle first. One ask stands per box while it stays idle: once its holder is told, it stands although a box comes free for a moment, until no
 * wait it was asked for is left (`closeLapsed`). The holder has `ANSWER_MS` from when it was TOLD, and one trial ends at a time. The lease a put-back holds
 * (`endHolder`) does not make its box used: it would close the ask it is there to serve.
 */
import { wouldBeGiven } from "../fleet-jobs/idle-boxes.ts";
import type { IdleFleet } from "../fleet-jobs/idle-boxes.ts";
import type { LeaseBox } from "../fleet-jobs/lease-boxes.ts";
import { holderOf } from "../fleet-jobs/claims.ts";
import { isTerminal } from "../fleet-jobs/types.ts";
import type { JobRequest, JobStateFile } from "../fleet-jobs/types.ts";
import { mayUse } from "../fleet-leases/grant.ts";
import type { Lease, Ledger } from "../fleet-leases/types.ts";
import { ANSWER_MS } from "../fleet-trials.ts";
import type { TrialRecord } from "../fleet-trials.ts";
import { closeAsks } from "./store.ts";
import type { Ask, Keep, Wait, WaitRecord } from "./store.ts";

/** A fleet job as the decision reads it. `state` is null for one that is queued. */
export type Job = { id: string; request: JobRequest; state: JobStateFile | null; cancelled: boolean };

export type Inputs = {
  /** The inventory, the drift and the trial records, which say what a job would be given. */
  fleet: IdleFleet;
  /** Each inventory box, whether it is working and whose trial it is on. */
  boxes: LeaseBox[];
  /** The ledger as it stands now. */
  ledger: Ledger;
  jobs: Job[];
};

/** A box on a trial. `idleSince` is null while it is in use. */
export type TrialBox = { box: string; holder: string; idleSince: number | null; waiting: string[] };

export type Decision = {
  record: WaitRecord;
  /** The box whose holder's time ran out, so its trial may end now; null when none, or while another is being ended. */
  endable: string | null;
  boxes: TrialBox[];
  /** The boxes some wait lacks now, or that are being put back: only their asks are handed out, shown or acted on. */
  wanted: Set<string>;
  /** The boxes each live wait can have now without asking anybody. */
  free: Map<string, string[]>;
};

const isLiveJob = (job: Job): boolean => !job.cancelled && (job.state === null || !isTerminal(job.state.state));
const byNumber = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });

/** The waits that have not lapsed, oldest first. */
export const liveWaits = (record: WaitRecord, now: number): Wait[] =>
  record.waits.filter((wait) => wait.expiresAt > now).sort((a, b) => a.since - b.since || byNumber(a.ticket, b.ticket));

const canUse = ({ want }: Wait, box: string): boolean => "count" in want || want.boxes.includes(box);

/**
 * The asks whose every wait has ended or lapsed, closed. Called BEFORE a wait is registered, so a ticket that comes back after lapsing, or another that comes
 * later, asks afresh and does not inherit the time the holder was told. It needs no record of the fleet.
 */
export function closeLapsed(record: WaitRecord, now: number): WaitRecord {
  const live = new Set(liveWaits(record, now).map((wait) => wait.ticket));
  const lapsed = record.asks.filter((ask) => ask.endingSince === null && ask.failed === null && !ask.waiting.some((ticket) => live.has(ticket)));
  return closeAsks(record, new Map(lapsed.map((ask) => [ask.id, "no ticket needs it"])), now);
}

/** The keeps that hold: not past, made by the box's holder, about the trial that is on it now. */
export const liveKeeps = (record: WaitRecord, trials: TrialRecord[], now: number): Keep[] => record.keeps.filter((keep) =>
  keep.until > now && trials.some((trial) => trial.box === keep.box && trial.owner === keep.holder && keep.at >= Date.parse(trial.startedAt)));

/** A live job that still wants the box: queued, or a running one with an entry in the ledger's queue that may use it. */
function wants(job: Job, box: string, { ledger }: Inputs): boolean {
  if (job.state === null) return true;
  const entry = ledger.queue.find((waiter) => waiter.holder === holderOf(job.id));
  return entry !== undefined && mayUse(entry, box) && !job.state.boxes.includes(box);
}

/**
 * Whether this job makes the box used: one that names it, whoever submitted it, or one of the holder's that would be given it. It counts while it waits for
 * the box, and also when it was submitted since the holder was asked, however soon it ended.
 */
function claimsBox(job: Job, trial: TrialRecord, inputs: Inputs, askedAt: number | null): boolean {
  const answered = askedAt !== null && job.request.label === trial.owner && Date.parse(job.request.submittedAt) > askedAt;
  if (!answered && !(isLiveJob(job) && wants(job, trial.box, inputs))) return false;
  const box = inputs.fleet.boxes.find((entry) => entry.name === trial.box)!;
  const { boxes } = job.request;
  if (boxes.kind === "named") return boxes.names.includes(trial.box);
  return job.request.label === trial.owner && wouldBeGiven(job.request, box, inputs.fleet);
}

const END_HOLDER = "fleet-trial-end:";

/** The holder (and id) of the lease a put-back takes on its box, one per ask. */
export const endHolder = ({ box, id }: Pick<Ask, "box" | "id">): string => `${END_HOLDER}${box}:${id}`;

/** Whether a lease is some put-back's on this box. */
export const isEndLeaseOn = (lease: Lease, box: string): boolean => lease.holder.startsWith(`${END_HOLDER}${box}:`);

const exclusivelyLeased = (ledger: Ledger): Set<string> => new Set(ledger.leases.filter((lease) => lease.kind !== "read").flatMap((lease) => lease.boxes));

const capturesOn = (jobs: Job[], box: string): NonNullable<Job["state"]>["captures"] => jobs.flatMap((job) => job.state?.captures.filter((capture) => capture.box === box) ?? []);

function isBusy(trial: TrialRecord, inputs: Inputs, askedAt: number | null): boolean {
  const others = { ...inputs.ledger, leases: inputs.ledger.leases.filter((lease) => !isEndLeaseOn(lease, trial.box)) };
  if (exclusivelyLeased(others).has(trial.box)) return true;
  // A capture already on a box ends and is kept, so one of a cancelled job is still under way. A job that has ended sends nothing, whatever its record says.
  if (capturesOn(inputs.jobs.filter((job) => job.state !== null && !isTerminal(job.state.state)), trial.box).some((capture) => capture.status === "dispatched")) return true;
  return inputs.jobs.some((job) => claimsBox(job, trial, inputs, askedAt));
}

const lastCaptureEnd = (jobs: Job[], box: string): number =>
  Math.max(0, ...capturesOn(jobs, box).map((capture) => Date.parse(capture.finishedAt ?? "")).filter((ms) => !Number.isNaN(ms)));

export type Seen = { trial: TrialRecord; busy: boolean; lastBusy: number | undefined; idleSince: number };

/** Each trial box of the inventory, whether it is in use and since when it has been idle: the one rule for "idle". */
export function seenBoxes(inputs: Inputs, record: WaitRecord, now: number): Seen[] {
  const inventory = new Set(inputs.fleet.boxes.map((box) => box.name));
  return inputs.fleet.trials.filter((trial) => inventory.has(trial.box)).map((trial) => {
    const ask = record.asks.find((entry) => entry.box === trial.box && entry.holder === trial.owner);
    const busy = isBusy(trial, inputs, ask?.openedAt ?? null);
    const lastBusy = busy ? now : record.lastBusy[trial.box];
    const idleSince = Math.max(Date.parse(trial.startedAt), lastCaptureEnd(inputs.jobs, trial.box), lastBusy ?? 0);
    return { trial, busy, lastBusy, idleSince };
  });
}

export const TRIAL_ENDED = "its trial there was ended and the box put back";

/** Why an ask no longer stands, or null. One that is being ended, or could not be, stands for as long as its trial does. */
function answeredBy(ask: Ask, seen: Seen | undefined, kept: boolean): string | null {
  if (!seen || seen.trial.owner !== ask.holder || seen.trial.startedAt !== ask.trialStartedAt) {
    return ask.endingSince === null ? "the trial on the box ended or was replaced" : TRIAL_ENDED;
  }
  if (ask.endingSince !== null || ask.failed !== null) return null;
  if (seen.busy || seen.idleSince > ask.openedAt) return "the box was in use";
  return kept ? "the holder keeps the box" : null;
}

type Lacking = { wait: Wait; lack: number; canUse: (box: string) => boolean };

/** What one wait still lacks once it has had its share of the free boxes, which it takes out of `free`. A ticket's own trial boxes are free to it. */
function shareOfFree(wait: Wait, free: LeaseBox[]): { got: string[]; lacking: Lacking } {
  const named = "boxes" in wait.want ? wait.want.boxes : null;
  const need = "count" in wait.want ? wait.want.count : wait.want.boxes.length;
  const usable = free.filter((box) => (box.trial === null || box.trial === wait.ticket) && (named === null || named.includes(box.box)));
  // A box of its own trial is nobody else's to have, so it is counted first.
  const got = usable.sort((a, b) => Number(b.trial !== null) - Number(a.trial !== null)).slice(0, need);
  for (const box of got) free.splice(free.indexOf(box), 1);
  const missing = named?.filter((name) => !got.some((box) => box.box === name));
  return { got: got.map((box) => box.box), lacking: { wait, lack: need - got.length, canUse: (box) => missing === undefined || missing.includes(box) } };
}

function countFree(inputs: Inputs, waits: Wait[]): { free: Map<string, string[]>; lacking: Lacking[] } {
  const leased = exclusivelyLeased(inputs.ledger);
  const left = inputs.boxes.filter((box) => box.out === null && !leased.has(box.box));
  const shares = waits.map((wait) => shareOfFree(wait, left));
  return {
    free: new Map(shares.map(({ got, lacking }) => [lacking.wait.ticket, got])),
    lacking: shares.map(({ lacking }) => lacking).filter(({ lack }) => lack > 0),
  };
}

/** The boxes that may be asked for, in the order they are: those being ended, those asked already (told first), then the longest idle. */
function candidates(inputs: Inputs, seen: Seen[], record: WaitRecord, kept: Set<string>): Seen[] {
  const working = new Set(inputs.boxes.filter((box) => box.out === null).map((box) => box.box));
  const askOf = (box: string): Ask | undefined => record.asks.find((ask) => ask.box === box);
  const rank = ({ trial }: Seen): [number, number] => {
    const ask = askOf(trial.box);
    if (!ask) return [3, 0];
    if (ask.endingSince !== null) return [0, ask.endingSince];
    return ask.toldAt === null ? [2, ask.openedAt] : [1, ask.toldAt];
  };
  return seen.filter(({ trial, busy }) => (!busy && !kept.has(trial.box) && working.has(trial.box) && !askOf(trial.box)?.failed) || askOf(trial.box)?.endingSince != null)
    .sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1] || a.idleSince - b.idleSince || byNumber(a.trial.box, b.trial.box));
}

/**
 * Box -> the waits it is wanted for. Each lacking box is its own ask, served in the order of waiting; an earlier wait moves to another box it can use when that
 * gives a later one, which named its boxes, a box of its own. A wait there is no other box for joins one. A holder's own wait never does.
 */
function assign(lacking: Lacking[], boxes: Seen[]): Map<string, Wait[]> {
  const usable = (entry: Lacking): string[] => boxes.map(({ trial }) => trial).filter((trial) => trial.owner !== entry.wait.ticket && entry.canUse(trial.box)).map((trial) => trial.box);
  const taken = new Map<string, Lacking>();
  const place = (entry: Lacking, tried: Set<string>): boolean => {
    const open = usable(entry).filter((box) => !tried.has(box) && taken.get(box)?.wait !== entry.wait);
    const found = open.find((box) => !taken.has(box)) ?? open.find((box) => { tried.add(box); return place(taken.get(box)!, tried); });
    if (found === undefined) return false;
    taken.set(found, entry);
    return true;
  };
  const short = lacking.map((entry) => {
    let lack = entry.lack;
    while (lack > 0 && place(entry, new Set())) lack -= 1;
    return { entry, lack };
  });
  const wanted = new Map([...taken].map(([box, entry]) => [box, [entry.wait]]));
  for (const { entry, lack } of short) {
    for (const box of usable(entry).filter((name) => wanted.has(name) && !wanted.get(name)!.includes(entry.wait)).slice(0, lack)) wanted.get(box)!.push(entry.wait);
  }
  return wanted;
}

const waitingFields = (waits: Wait[]): Pick<Ask, "waiting" | "waitingSince"> => ({ waiting: waits.map((wait) => wait.ticket), waitingSince: Math.min(...waits.map((wait) => wait.since)) });

/** Whether nothing keeps an ask that no wait lacks a box of now: one nobody was told, or that no wait could use. */
const isUnneeded = (ask: Ask, wanted: Map<string, Wait[]>, waits: Wait[]): boolean => ask.endingSince === null && ask.failed === null && !wanted.has(ask.box)
  && (ask.toldAt === null || !waits.some((wait) => wait.ticket !== ask.holder && canUse(wait, ask.box)));

/** The open asks brought to what is wanted: new ones opened, standing ones naming who waits now, and those nobody needs closed. */
function settleAsks(record: WaitRecord, seen: Seen[], wanted: Map<string, Wait[]>, { now, newId }: { now: number; newId: () => string }): WaitRecord {
  const unneeded = new Map(record.asks.filter((ask) => isUnneeded(ask, wanted, record.waits)).map((ask) => [ask.id, "no ticket needs it"]));
  const standing = closeAsks(record, unneeded, now);
  const renamed = standing.asks.map((ask) => wanted.has(ask.box) ? { ...ask, ...waitingFields(wanted.get(ask.box)!) } : ask);
  const opened = [...wanted].filter(([box]) => !standing.asks.some((ask) => ask.box === box)).map(([box, waits]): Ask => {
    const { trial, idleSince } = seen.find((entry) => entry.trial.box === box)!;
    return { id: newId(), holder: trial.owner, box, trialStartedAt: trial.startedAt, idleSince, ...waitingFields(waits), openedAt: now, toldAt: null, endingSince: null, failed: null };
  });
  return { ...standing, asks: [...renamed, ...opened] };
}

/** The ask that has had its time, the longest told first, one whose put-back did not start after those not tried; none while a trial is being ended. */
function endableBox(asks: Ask[], wanted: Set<string>, now: number): string | null {
  if (asks.some((ask) => ask.endingSince !== null)) return null;
  const overdue = asks.filter((ask) => wanted.has(ask.box) && ask.failed === null && ask.toldAt !== null && now - ask.toldAt >= ANSWER_MS);
  const triedAt = (ask: Ask): number => ask.notStarted?.at ?? 0;
  return overdue.sort((a, b) => triedAt(a) - triedAt(b) || a.toldAt! - b.toldAt!)[0]?.box ?? null;
}

export function decide(inputs: Inputs, before: WaitRecord, { now, newId }: { now: number; newId: () => string }): Decision {
  const waits = liveWaits(before, now);
  const keeps = liveKeeps(before, inputs.fleet.trials, now);
  const kept = new Set(keeps.map((keep) => keep.box));
  const seen = seenBoxes(inputs, before, now);
  const answered = new Map(before.asks.flatMap((ask) => {
    const why = answeredBy(ask, seen.find((entry) => entry.trial.box === ask.box), kept.has(ask.box));
    return why === null ? [] : [[ask.id, why] as const];
  }));
  const lastBusy = Object.fromEntries(seen.flatMap(({ trial, lastBusy: at }) => at === undefined ? [] : [[trial.box, at]]));
  const current = closeAsks({ ...before, waits, keeps, lastBusy }, answered, now);
  const { free, lacking } = countFree(inputs, waits);
  const assigned = assign(lacking, candidates(inputs, seen, current, kept));
  const record = settleAsks(current, seen, assigned, { now, newId });
  const wanted = new Set([...assigned.keys(), ...record.asks.filter((ask) => ask.endingSince !== null).map((ask) => ask.box)]);
  const boxes = seen.map(({ trial, busy, idleSince }): TrialBox => ({
    box: trial.box, holder: trial.owner, idleSince: busy ? null : idleSince,
    waiting: busy ? [] : lacking.filter((entry) => entry.wait.ticket !== trial.owner && entry.canUse(trial.box)).map((entry) => entry.wait.ticket),
  }));
  return { record, endable: endableBox(record.asks, wanted, now), boxes, wanted, free };
}
