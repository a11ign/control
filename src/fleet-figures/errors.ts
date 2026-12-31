/**
 * ONE LINE FOR EACH ERROR (A11-1061), out of the same inputs as the figures. PURE. Every line has a fixed `id` made from its source, so an error read
 * twice is one line: the sender remembers the ids. A line holds closed words, a box name and a job ID, and never a message.
 */
import { readerOf } from "./figures.ts";
import { shuttingDown } from "./leased.ts";
import { sweptSilentSince } from "./silence.ts";
import type { BoxError, Window } from "./box-watch.ts";
import type { Inputs, Job } from "./inputs.ts";
import type { BrowserExit, LineReader } from "./kinds.ts";
import { endsACapturesBrowser } from "./kinds.ts";
import { isFactsJob, isTerminal } from "../fleet-jobs/types.ts";
import type { CaptureEntry } from "../fleet-jobs/types.ts";
import { JOB_ID } from "../fleet-jobs/store.ts";

/** `process`, `processMb` and `BrowserExit`'s two are optional because the control machine and the sender can be on different commits. */
export type ErrorLine = { id: string; at: number; box: string; kind: string; job: string; reader: LineReader; process?: string; processMb?: number } & BrowserExit;

/** A job's next capture is sent within this of the one before, so memory seen low in between still belongs to the job. */
const CAPTURE_GAP_MS = 60_000;

/** How far back an error is ever asked for. */
export const LOOKBACK_MS = 7 * 24 * 3_600_000;

const BOX_NAME = /^[\w.-]{1,64}$/;
/** A worker's `fault` is a short code; anything else could be a message. */
const FAULT_CODE = /^[a-z][a-z0-9-]{0,40}$/;
/** The capture client's own deadline, which it says in words and no code. */
const CLIENT_DEADLINE = /did not finish within/;
/** How the runner words a bounce (`WHY` in `runner.ts`). */
const BOUNCE_KINDS: [string, string][] = [["refused", "capture-refused"], ["timed out", "capture-timed-out"], ["a foreign window", "foreign-window"]];

function failureKind(inputs: Inputs, job: string, entry: CaptureEntry): string {
  const fault = (inputs.record(job, entry.file)?.capture as { fault?: unknown } | null | undefined)?.fault;
  if (typeof fault === "string" && FAULT_CODE.test(fault)) return fault;
  if (entry.httpStatus !== 0) return "capture-failed";
  return CLIENT_DEADLINE.test(entry.error ?? "") ? "capture-timed-out" : "capture-no-answer";
}

/**
 * A capture that was sent and failed. One never sent is its box's leaving, which has its own line. One that failed as `edge-frozen` has no line here: the box
 * tells each freeze itself (`recentErrors`), also the one its own retry absorbed (A11-1161).
 */
function failedCaptures(inputs: Inputs, { id, request, state }: Job, since: number): ErrorLine[] {
  return state!.captures.flatMap((entry) => {
    const at = Date.parse(entry.finishedAt ?? "");
    if (entry.status !== "failed" || !entry.startedAt || !(at >= since)) return [];
    const kind = failureKind(inputs, id, entry);
    return kind === "edge-frozen" ? [] : [{ id: `${id}:${entry.file}:${at}`, at, box: entry.box, kind, job: id, reader: readerOf(request, entry) }];
  });
}

function handedBack({ id, request, state }: Job, since: number): ErrorLine[] {
  return state!.captures.flatMap((entry) => (entry.bounces ?? []).flatMap((bounce) => {
    const at = Date.parse(bounce.at);
    const kind = BOUNCE_KINDS.find(([words]) => bounce.reason.startsWith(words))?.[1];
    return at >= since && kind ? [{ id: `${id}:${entry.file}:bounce:${at}`, at, box: bounce.box, kind, job: id, reader: readerOf(request, entry) }] : [];
  }));
}

/** The store keeps no time for a box's leaving, so the last thing the job says of the box stands for it, and the job's start when it says nothing. */
function lastSeenIn({ state }: Job, box: string): number {
  const times = state!.captures.flatMap((c) => [...(c.box === box ? [c.finishedAt] : []), ...(c.bounces ?? []).filter((b) => b.box === box).map((b) => b.at)]);
  return Math.max(...[...times, state!.startedAt].map((at) => Date.parse(at ?? "")).filter(Number.isFinite), 0);
}

/**
 * Its time can be older than the last read, so it is held to the lookback and not to `since`: the sender's memory keeps it one line.
 */
function leftBoxes(job: Job, floor: number): ErrorLine[] {
  const { id, state } = job;
  if (isTerminal(state!.state) && !(Date.parse(state!.finishedAt ?? "") >= floor)) return [];
  return state!.dropped.flatMap(({ box }) => {
    const at = lastSeenIn(job, box);
    return at >= floor ? [{ id: `${id}:${box}:left`, at, box, kind: "box-left-job", job: id, reader: "none" as const }] : [];
  });
}

function jobErrors(inputs: Inputs, since: number, floor: number): ErrorLine[] {
  return (inputs.jobs ?? []).flatMap((job) => {
    if (!job.state || isFactsJob(job.request) || !JOB_ID.test(job.id)) return [];
    return [...failedCaptures(inputs, job, since), ...handedBack(job, since), ...leftBoxes(job, floor)];
  });
}

const ofNoJob = (line: Omit<ErrorLine, "job" | "reader">, reader: LineReader = "none"): ErrorLine => ({ ...line, job: "none", reader });

/** When a capture ended: never, while a running job still has it out. NaN when the store does not say. */
function endOf({ state }: Job, entry: CaptureEntry): number {
  if (entry.status === "dispatched") return state!.state === "running" ? Infinity : NaN;
  return Date.parse(entry.finishedAt ?? "");
}

/** One stretch of a capture on a box. A bounce keeps no start: `startedAt` is then `-Infinity`. */
type Run = { box: string; startedAt: number; endedAt: number };

/**
 * A capture that was handed back loses its start, so a bounce stands for its run, told only near `at`: the sender reads within a minute of a line. A
 * refused capture never ran on the box.
 */
function bouncedRuns(entry: CaptureEntry, at: number): Run[] {
  return (entry.bounces ?? []).flatMap(({ box, at: bouncedAt, reason }) => {
    const endedAt = Date.parse(bouncedAt);
    return !reason.startsWith("refused") && endedAt <= at + CAPTURE_GAP_MS ? [{ box, startedAt: -Infinity, endedAt }] : [];
  });
}

const runsOf = (job: Job, entry: CaptureEntry, at: number): Run[] =>
  [{ box: entry.box, startedAt: Date.parse(entry.startedAt ?? ""), endedAt: endOf(job, entry) }, ...bouncedRuns(entry, at)];

type Named = { job: string; reader: LineReader };
type Near = Named & { startedAt: number; endedAt: number };

/** The captures on `box` that were under way at some time of `window`, or had ended at most `gap` before it. */
function capturesNear(jobs: Job[], box: string, { from, to }: Window, gap: number): Near[] {
  return jobs.flatMap((job) => (!job.state || isFactsJob(job.request) || !JOB_ID.test(job.id) ? [] : job.state.captures.flatMap((entry) => runsOf(job, entry, to)
    .filter((run) => run.box === box && run.startedAt <= to && run.endedAt >= from - gap)
    .map(({ startedAt, endedAt }) => ({ job: job.id, reader: readerOf(job.request, entry), startedAt, endedAt })))));
}

/** The job and reader of the capture on `box` at `at`: the one under way, else the last one that ended just before. Null when there is neither. */
function captureAt(jobs: Job[], box: string, at: number): Named | null {
  const sinceEnd = (capture: Near) => Math.max(0, at - capture.endedAt);
  const [best] = capturesNear(jobs, box, { from: at, to: at }, CAPTURE_GAP_MS).sort((a, b) => sinceEnd(a) - sinceEnd(b) || b.startedAt - a.startedAt);
  return best ? { job: best.job, reader: best.reader } : null;
}

/**
 * The job and reader of a crashed or frozen browser's capture, or null when they cannot be told: the box's clock is not this one's, so it is only known to lie
 * in `here`, and two different answers in it name neither. A `waiting` browser was no capture's. One lost while closing may outlast its capture.
 */
function endedBrowserCapture(jobs: Job[], box: string, { during, here }: BoxError): Named | null {
  if (during === "waiting" || !here) return null;
  const couldBe = capturesNear(jobs, box, here, during === "closing" ? CAPTURE_GAP_MS : 0);
  const [first, ...others] = couldBe.map(({ job, reader }) => ({ job, reader }));
  return first && others.every(({ job, reader }) => job === first.job && reader === first.reader) ? first : null;
}

/** The job and reader a box's own error is given. A job leads to the page on the control plane, and no line holds a page address. */
function captureOf(jobs: Job[], box: string, error: BoxError): Named | null {
  if (error.kind === "memory-low") return captureAt(jobs, box, error.at);
  return endsACapturesBrowser(error.kind) ? endedBrowserCapture(jobs, box, error) : null;
}

/**
 * Held to the lookback and not to `since`: a box's own error carries the box's clock, and the sender's memory keeps it one line. A parked box is off on
 * purpose, so its silence is no error.
 */
function watchErrors({ watch, inventory, jobs }: Inputs, floor: number): ErrorLine[] {
  const parked = new Set((inventory ?? []).filter((box) => box.parked).map((box) => box.name));
  return Object.entries(watch?.boxes ?? {}).flatMap(([box, record]) => record.errors.filter((e) => e.at >= floor && !(e.kind === "box-unreachable" && parked.has(box)))
    .map((error) => {
      const { reader, ...told } = error;
      // `here` is for finding the capture, and is no part of a line.
      delete told.here;
      return { ...ofNoJob({ ...told, box }, reader), ...captureOf(jobs ?? [], box, error) };
    }));
}

/**
 * A box the sweep found silent (`sweptSilentSince`), told only where the watch cannot tell it: a box the power-off switched off, or one the watch has no
 * record of. A box the watch counts is its to say, so one outage is one line. A parked box is off on purpose, and so is one the power-off is switching
 * off now: its stamp is not written yet.
 */
function sweepErrors(inputs: Inputs, floor: number): ErrorLine[] {
  const { sweep, watch, inventory, offBoxes, ledger } = inputs;
  const theWatchs = (box: string): boolean => Boolean(watch?.boxes[box]) && !offBoxes?.includes(box);
  const expected = new Set((inventory ?? []).filter((box) => !box.parked).map((box) => box.name));
  return Object.keys(sweep?.boxes ?? {}).flatMap((box) => {
    const at = sweptSilentSince(box, inputs);
    const toTell = at !== null && at >= floor && expected.has(box) && !theWatchs(box) && !watch?.boxes[box]?.silentSaid && !(ledger && shuttingDown(ledger, box));
    return toTell ? [ofNoJob({ id: `sweep:${box}:${at}`, at, box, kind: "box-unreachable" })] : [];
  });
}

/** A freeze lever that did not hold, and a deploy, provision or patch that failed on a box. */
function updateErrors({ freeze, plays, inventory }: Inputs, since: number, floor: number): ErrorLine[] {
  const unheld = Object.entries(freeze?.missed ?? {}).flatMap(([box, miss]) => {
    const at = Date.parse(miss.since);
    return miss.why === "not-held" && at >= floor ? [ofNoJob({ id: `freeze:${box}:${at}`, at, box, kind: "update-failed" })] : [];
  });
  // A recap also names the hosts that are no box, such as `localhost`.
  const boxes = inventory && new Set(inventory.map((box) => box.name));
  const failed = (plays ?? []).filter((play) => play.at >= since && (boxes?.has(play.box) ?? true)).map((play) => ofNoJob({ id: `play:${play.unit}:${play.box}:${play.at}`, at: play.at, box: play.box, kind: "update-failed" }));
  return [...unheld, ...failed];
}

/** Every error since `since` (never more than the lookback ago), oldest first. */
export function errorsFrom(inputs: Inputs, since: number): ErrorLine[] {
  const floor = inputs.now - LOOKBACK_MS;
  const from = Math.max(since, floor);
  return [...jobErrors(inputs, from, floor), ...watchErrors(inputs, floor), ...sweepErrors(inputs, floor), ...updateErrors(inputs, from, floor)]
    .filter((line) => BOX_NAME.test(line.box))
    .sort((a, b) => a.at - b.at);
}
