/**
 * THE FLEET'S FIGURES (A11-1061), worked out from what the control plane already holds. PURE: `read.ts` reads, this counts. An input that could not be read
 * is null, and what needs it gives NO figure: never a guess. `a11y_fleet_source_read` says which.
 */
import { booksBox } from "./leased.ts";
import { asleepSince } from "../fleet-asleep/asleep.ts";
import type { Inputs, Job } from "./inputs.ts";
import { SILENT_AFTER_MS } from "./box-watch.ts";
import { STEPS } from "../checkout-follow/failure.ts";
import type { FollowState } from "../checkout-follow/state.ts";
import { READERS } from "./kinds.ts";
import type { Reader } from "./kinds.ts";
import { isFactsJob } from "../fleet-jobs/types.ts";
import type { CaptureEntry, JobRequest } from "../fleet-jobs/types.ts";

export type Sample = { name: string; labels: Record<string, string>; value: number };

export const BOX_STATES = ["capturing", "held", "idle", "unreachable", "off_on_purpose", "asleep"] as const;
export type BoxStateName = (typeof BOX_STATES)[number];
export const OUTCOMES = ["done", "failed"] as const;

const HOUR_MS = 3_600_000;
/** A box's free memory is sent only while its last answer is newer than this: an older number would read as a current one. */
export const MEMORY_FRESH_MS = 2 * 60_000;
const MB = 1024 * 1024;
/** `HEARTBEAT_STALE_MS` of the job service (`fleet-jobs/view.ts`); a test holds the two equal. */
export const SERVICE_STALE_MS = 30_000;

const sample = (name: string, value: number, labels: Record<string, string> = {}): Sample => ({ name: `a11y_fleet_${name}`, labels, value });

/** The reader a capture asked for, as the worker itself decides: `guidepup` when the body does not say `own`. */
export function readerOf(request: JobRequest, entry: CaptureEntry): Reader {
  const body = (entry.case === undefined ? undefined : request.cases?.find((c) => c.id === entry.case)?.body) ?? request.body;
  return body?.screenReaderBackend === "own" ? "own" : "guidepup";
}

/** The boxes with a capture on them in a running page or case job. */
function capturingBoxes(jobs: Job[]): Set<string> {
  return new Set(jobs.flatMap(({ request, state }) => (state?.state !== "running" || isFactsJob(request)
    ? [] : state.captures.filter((c) => c.status === "dispatched").map((c) => c.box))));
}

/** Not switched off by the idle power-off, or leased all the same. Null when the power-off's state could not be read and no lease answers it. */
export function shouldBeOn(box: { name: string; parked: boolean }, leased: boolean, offBoxes: string[] | null): boolean | null {
  if (box.parked) return false;
  if (leased) return true;
  return offBoxes === null ? null : !offBoxes.includes(box.name);
}

/** Whether the box is to be read as unreachable, or null when a record that would say so could not be read. */
function unreachable(box: string, inputs: Inputs, on: boolean | null): boolean | null {
  const { watch, sweep } = inputs;
  if (!watch || !sweep) return null;
  const record = watch.boxes[box];
  // The sweep woke it and it did not answer, and the watch has heard nothing from it since.
  const sweptSilent = Boolean(sweep.boxes[box]?.unreachableSince) && !((record?.answeredAt ?? 0) > Date.parse(sweep.sweptAt));
  if (sweptSilent) return true;
  if (on === null) return null;
  return on && record !== undefined && watch.at - record.quietSince >= SILENT_AFTER_MS;
}

/** The first state that applies, or null when it cannot be told. */
function stateOf(box: { name: string; parked: boolean }, inputs: Inputs, capturing: Set<string>): BoxStateName | null {
  const leased = booksBox(inputs.ledger!, box.name);
  if (leased) return capturing.has(box.name) ? "capturing" : "held";
  if (box.parked) return "off_on_purpose";
  const silent = unreachable(box.name, inputs, shouldBeOn(box, leased, inputs.offBoxes));
  if (silent === null) return null;
  return silent ? "unreachable" : idleOrAsleep(box.name, inputs);
}

/** A box the power-off stamped answers no `/health` (the stamp is dropped at the first answer). Null when the wake proofs could not be read. */
function idleOrAsleep(box: string, { offBoxes, asleepRecords }: Inputs): BoxStateName | null {
  if (!offBoxes?.includes(box)) return "idle";
  if (!asleepRecords) return null;
  return asleepSince({ name: box, answered: false, parked: false }, asleepRecords) === null ? "idle" : "asleep";
}

function boxStates(inputs: Inputs): Sample[] {
  const { inventory, ledger, jobs } = inputs;
  if (!inventory || !ledger || !jobs) return [];
  const capturing = capturingBoxes(jobs);
  return inventory.flatMap((box) => {
    const state = stateOf(box, inputs, capturing);
    return state === null ? [] : BOX_STATES.map((name) => sample("box_state", name === state ? 1 : 0, { box: box.name, state: name }));
  });
}

/** The figure the sender times (A11-1061): boxes that stand idle while a job waits. */
export const IDLE_WHILE_WAITING = "a11y_fleet_idle_boxes_while_jobs_wait";

/** How many boxes are `idle` or `asleep` (a job wakes it) while at least one job is waiting, 0 when none is waiting. Absent when the states or the jobs cannot be told. */
function idleWhileWaiting(states: Sample[], jobs: Job[] | null): Sample[] {
  if (!jobs || !states.length) return [];
  const waiting = jobs.some(isWaiting);
  const idle = states.filter((s) => (s.labels.state === "idle" || s.labels.state === "asleep") && s.value === 1).length;
  return [{ name: IDLE_WHILE_WAITING, labels: {}, value: waiting ? idle : 0 }];
}

/** Time since the last answer, for the boxes that should be on: a parked box and one the power-off switched off have none. */
function silentSeconds({ inventory, ledger, offBoxes, watch }: Inputs): Sample[] {
  if (!inventory || !ledger || !watch) return [];
  return inventory.flatMap((box) => {
    const record = watch.boxes[box.name];
    if (!record || shouldBeOn(box, booksBox(ledger, box.name), offBoxes) !== true) return [];
    return [sample("box_silent_seconds", Math.max(0, Math.round((watch.at - record.quietSince) / 1000)), { box: box.name })];
  });
}

/** Free memory as each box last told it, as of the watch's own time. A parked, switched-off or silent box has no figure. */
function freeMemory({ inventory, ledger, offBoxes, watch }: Inputs): Sample[] {
  if (!inventory || !ledger || !watch) return [];
  return inventory.flatMap((box) => {
    const record = watch.boxes[box.name];
    if (shouldBeOn(box, booksBox(ledger, box.name), offBoxes) !== true || typeof record?.freeMemoryMb !== "number" || record.answeredAt === null || watch.at - record.answeredAt >= MEMORY_FRESH_MS) return [];
    return [sample("box_memory_free_bytes", record.freeMemoryMb * MB, { box: box.name })];
  });
}

/** A page or case job in the queue. A facts read asks for no box to capture on, so it neither waits nor runs here. */
const isWaiting = (job: Job): boolean => !job.state && !job.cancelled && !isFactsJob(job.request);

function jobCounts(jobs: Job[]): Sample[] {
  const running = jobs.filter((job) => job.state?.state === "running" && !isFactsJob(job.request)).length;
  const waiting = jobs.filter(isWaiting).length;
  return [sample("jobs", running, { state: "running" }), sample("jobs", waiting, { state: "waiting" })];
}

type Ended = { reader: Reader; outcome: (typeof OUTCOMES)[number]; seconds: number };

/** The captures that ended in the last hour: `done` or `failed` with both times. A facts read, a skipped capture and one never sent are not captures. */
function endedInTheLastHour(jobs: Job[], now: number): Ended[] {
  return jobs.flatMap(({ request, state }) => (!state || isFactsJob(request) ? [] : state.captures.flatMap((entry) => {
    const { status, startedAt, finishedAt } = entry;
    if ((status !== "done" && status !== "failed") || !startedAt || !finishedAt) return [];
    const ended = Date.parse(finishedAt);
    return ended > now - HOUR_MS && ended <= now ? [{ reader: readerOf(request, entry), outcome: status, seconds: (ended - Date.parse(startedAt)) / 1000 }] : [];
  })));
}

const median = (sorted: number[]): number => (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.ceil((sorted.length - 1) / 2)]!) / 2;
/** The nearest-rank 90th percentile. */
const p90 = (sorted: number[]): number => sorted[Math.ceil(sorted.length * 0.9) - 1]!;

function captureFigures(jobs: Job[], now: number): Sample[] {
  const ended = endedInTheLastHour(jobs, now);
  return READERS.flatMap((reader) => {
    const mine = ended.filter((c) => c.reader === reader);
    const counts = OUTCOMES.map((outcome) => sample("captures_last_hour", mine.filter((c) => c.outcome === outcome).length, { reader, outcome }));
    const times = mine.filter((c) => c.outcome === "done").map((c) => c.seconds).sort((a, b) => a - b);
    if (!times.length) return counts;
    return [...counts, sample("capture_seconds_last_hour", median(times), { reader, stat: "median" }), sample("capture_seconds_last_hour", p90(times), { reader, stat: "p90" })];
  });
}

/** The trial boxes (A11-1092): how long each has been idle, how many idle ones are not kept while a ticket waits, and how many wait. No ticket key. */
function trialFiguresOf(trials: Inputs["trials"]): Sample[] {
  if (!trials) return [];
  const idle = trials.boxes.flatMap(({ box, idleSeconds, kept }) => idleSeconds === null ? [] : [{ box, idleSeconds, kept }]);
  return [
    ...idle.map(({ box, idleSeconds }) => sample("trial_box_idle_seconds", idleSeconds, { box })),
    sample("trial_boxes_idle_while_ticket_waits", trials.waiting > 0 ? idle.filter((entry) => !entry.kept).length : 0),
    sample("tickets_waiting_for_box", trials.waiting),
  ];
}

/** The updaters run every 5 minutes or more often, and a play may take 30: after that long with no word, one has stopped. */
export const UPDATER_SILENT_MS = 30 * 60_000;
export const COPY_WAITS = ["none", "next-check", "moving", "play-running", "jobs-running", "updater-silent", ...STEPS.map((step) => `failed-${step}` as const)] as const;
export type CopyWait = (typeof COPY_WAITS)[number];
export type CopyName = "control" | "fleet-jobs" | "fleet-cli";

/** Reasons under which nothing has asked `main` lately, so a copy that was on it may no longer be. */
const MAIN_UNSEEN: CopyWait[] = ["updater-silent", "failed-fetch", "failed-plays"];

/** Why the copy is where it is now: one closed word, never a message or a commit. */
function waitOf({ checkedAt, waiting, moving, failure, behindSince }: FollowState, now: number): CopyWait {
  if (now - Date.parse(checkedAt) > UPDATER_SILENT_MS) return "updater-silent";
  if (waiting) return waiting;
  if (moving) return "moving";
  if (failure) return `failed-${failure.step}`;
  return behindSince === null ? "none" : "next-check";
}

/** Whole minutes behind `main`, 0 on it. Null when that cannot be told, because 0 would say the copy is up to date. */
function minutesBehind({ head, behindSince, mainUnseen }: FollowState, wait: CopyWait, now: number): number | null {
  if (behindSince !== null) return Math.max(0, Math.floor((now - Date.parse(behindSince)) / 60_000));
  return head === null || mainUnseen || MAIN_UNSEEN.includes(wait) ? null : 0;
}

/** How far behind `main` one copy of control is, and why. A copy whose state could not be read has no figure. */
export function copyFigures(copy: CopyName, state: FollowState | null, now: number): Sample[] {
  if (!state) return [];
  const wait = waitOf(state, now);
  const minutes = minutesBehind(state, wait, now);
  return [
    ...(minutes === null ? [] : [sample("copy_behind_minutes", minutes, { copy })]),
    ...COPY_WAITS.map((reason) => sample("copy_waits", reason === wait ? 1 : 0, { copy, reason })),
  ];
}

export function figuresFrom(inputs: Inputs): Sample[] {
  const { jobs, beat, now } = inputs;
  const states = boxStates(inputs);
  return [
    ...states,
    ...idleWhileWaiting(states, jobs),
    ...silentSeconds(inputs),
    ...freeMemory(inputs),
    ...trialFiguresOf(inputs.trials),
    ...(jobs ? [...jobCounts(jobs), ...captureFigures(jobs, now)] : []),
    ...copyFigures("control", inputs.copies.control, now),
    ...copyFigures("fleet-jobs", inputs.copies.jobs, now),
    sample("service_up", beat && now - Date.parse(beat.heartbeatAt) < SERVICE_STALE_MS ? 1 : 0),
    ...Object.entries(inputs.sources).map(([source, readable]) => sample("source_read", readable ? 1 : 0, { source })),
  ];
}
