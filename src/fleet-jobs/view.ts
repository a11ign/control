import { SERVICE_CHECKOUT, STORE_DIR } from "./paths.ts";
import { formatDuration } from "./duration.ts";
import { askedBoxes, captureCount, isFactsJob, isTerminal } from "./types.ts";
import { idlingLine, idlingOf } from "./idle.ts";
import type { Idling } from "./idle.ts";
import type { LeftOut } from "./cannot-use.ts";
import { CHANNELS } from "./self-agreement.ts";
import { UNPLACED } from "./plan.ts";
import { hadBoxes, unplaced } from "./partial-start.ts";
import type { Channel, Rate, SelfAgreement } from "./self-agreement.ts";
import type { Trial } from "./trial.ts";
import { stampMismatches } from "./manifest.ts";
import type { Awaiting, CaptureEntry, JobRequest, JobState, JobStateFile, Moved } from "./types.ts";

/** `drains`: the service keeps its boxes booked while it stops, so it may be moved with jobs running. A service from before A11-1068 does not say it. */
export type ServiceBeat = { pid: number; commit: string; startedAt: string; heartbeatAt: string; drains?: boolean };

/** A beat older than this is a service that is not running. The service writes one every 5 s. */
export const HEARTBEAT_STALE_MS = 30_000;

export type BoxProgress = { box: string; done: number; failed: number; total: number };

/** A queued job's standing in the lease queue. `estimatedStart` is null, with `estimateReason`, when an input to the estimate is missing. */
export type QueueView = {
  place: number | null; of: number; estimatedStart: string | null; estimateReason: string | null; waitingOn: string[];
  /** The boxes a named job cannot have now, by name. */
  heldBoxes?: string[];
  /** Why each box is left out, when no box is known to come free (A11-1166); `leftOutUnread` says why that cannot be told. */
  leftOut?: LeftOut[];
  leftOutUnread?: string;
};

export type JobView = {
  id: string;
  label: string;
  state: JobState;
  reason: string | null;
  submittedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  pages: number;
  passes: number;
  /** The number of cases of a case job, or null for a page job. */
  cases: number | null;
  /** `"facts"` for a job that reads boxes' hardware: its entries are reads, not captures. */
  kind: "facts" | null;
  recaptureOf: string | null;
  /** For an `--each-box` job, how many boxes capture each page (null while a `ready` job is queued); null for any other job. */
  eachBox: { boxes: number | null } | null;
  /** The boxes an `--idle-before` job is idling now and until when; null once the idle has ended, and for a job without one. */
  idle: Idling | null;
  /** Why the job was submitted with `--all-at-once` (its `reason` null for a job from before one was required), or null for a job without it. */
  allAtOnce: { reason: string | null } | null;
  /** The job whose boxes this one's pages go to (`--same-box-as`), and its state; null for a job without it. */
  sameBoxAs: { job: string; state: string } | null;
  /** The captures of a `--same-box-as` job that are not on the box that read them. */
  moved: Moved[];
  /** The candidate worker release this job tries on its boxes (A11-673), or null for a job on the manifest's release. */
  trial: Trial | null;
  total: number;
  done: number;
  failed: number;
  /** Captures skipped because their group's `skipWhen` matched; they count as done. */
  skipped: number;
  remaining: number;
  boxes: BoxProgress[];
  /** How many boxes the job has now, and how many it asked for (null for `ready`). */
  holding: { on: number; of: number | null };
  /** What a running job still waits for (A11-1065), or null when it waits for nothing. */
  awaiting: Awaiting | null;
  /** Captures that wait for another box. */
  unplaced: number;
  failedCaptures: { page: string; pass: number; case: string | null; box: string; httpStatus: number | null; error: string | null }[];
  dropped: { box: string; reason: string }[];
  /** The manifest's line for each box whose captures name another worker code than it served when the job began (A11-983). */
  stampMismatches: string[];
  estimatedFinish: string | null;
  estimate: string;
  /** Where the job stands in the queue for its boxes, or null when it is not waiting for any. */
  queue: QueueView | null;
  results: { location: string; fetch: string };
  service: (ServiceBeat & { alive: boolean }) | null;
  /** Whether two passes of each page agree, from the manifest once the job is done; null while it runs or when it has no passes to compare. */
  selfAgreement: SelfAgreement | null;
  selfAgreementReason: string | null;
};

const finished = (c: CaptureEntry): boolean => c.status === "done" || c.status === "failed" || c.status === "skipped";
const duration = (c: CaptureEntry): number | null =>
  c.startedAt && c.finishedAt ? Date.parse(c.finishedAt) - Date.parse(c.startedAt) : null;
const mean = (values: number[]): number | null => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

/**
 * When the job should end: for each box, its unfinished captures times the mean duration of the captures that box has finished in THIS job (the
 * job's overall mean for a box that has finished none), and the latest box decides. `null` until a first capture has ended, because a guess
 * from nothing would read as a promise. PURE.
 */
export function estimateFinish(captures: CaptureEntry[], now: number): number | null {
  const jobMean = mean(captures.map(duration).filter((ms): ms is number => ms !== null));
  if (jobMean === null) return null;
  const boxes = [...new Set(captures.map((c) => c.box))];
  const eta = boxes.map((box) => {
    const mine = captures.filter((c) => c.box === box);
    const own = mean(mine.map(duration).filter((ms): ms is number => ms !== null));
    return mine.filter((c) => !finished(c)).length * (own ?? jobMean);
  });
  return now + Math.max(0, ...eta);
}

export const resultsLocation = (id: string, storeDir: string = STORE_DIR): string => `control:${storeDir}/${id}/results`;

const boxProgress = (captures: CaptureEntry[]): BoxProgress[] => [...new Set(captures.map((c) => c.box))].filter((box) => box !== UNPLACED).map((box) => {
  const mine = captures.filter((c) => c.box === box);
  return { box, done: mine.filter(finished).length, failed: mine.filter((c) => c.status === "failed").length, total: mine.length };
});

/** The estimate as `status` states it: nothing once the job has ended, "unknown" before a first capture has, otherwise a time. */
const estimateText = (ended: boolean, eta: number | null, waiting: number, source: string | undefined): string => {
  if (ended) return "ended";
  if (waiting) return `unknown: ${waitForBox(waiting, source)}`;
  return eta === null ? "unknown until the first capture ends" : new Date(eta).toISOString();
};

const waitForBox = (captures: number, source: string | undefined): string => `${captures} ${captures === 1 ? "capture waits" : "captures wait"} for ${source === undefined ? "another box" : `the box that reads each in ${source}`}`;

/** The boxes a job has: those it was given and has not dropped. */
const holdingOf = (request: JobRequest, state: JobStateFile | null): JobView["holding"] => ({
  on: state ? [...hadBoxes(state)].filter((box) => !state.dropped.some((d) => d.box === box)).length : 0,
  of: askedBoxes(request.boxes),
});

const failedCapturesOf = (captures: CaptureEntry[]): JobView["failedCaptures"] => captures.filter((c) => c.status === "failed").map((c) => ({
  page: c.page, pass: c.pass, case: c.case ?? null, box: c.box, httpStatus: c.httpStatus ?? null, error: c.error ?? null }));

const serviceOf = (beat: ServiceBeat | null, now: number): JobView["service"] =>
  beat ? { ...beat, alive: now - Date.parse(beat.heartbeatAt) < HEARTBEAT_STALE_MS } : null;

/** What a job with no `state.json` has: nothing done, nothing started. */
const NOT_STARTED = { state: "queued" as const, reason: null, captures: [] as CaptureEntry[], dropped: [] as { box: string; reason: string }[], startedAt: null, finishedAt: null };

const reasonOf = (reason: string | null | undefined, jobState: JobState, cancelled: boolean): string | null =>
  reason ?? (jobState === "queued" && cancelled ? "cancel requested" : null);

const isoOrNull = (ms: number | null): string | null => ms === null ? null : new Date(ms).toISOString();

/** The two self-agreement fields of a view: the report, or why there is none (a job that has not ended says so). */
function selfAgreementOfView(manifest: { selfAgreement: SelfAgreement | null; selfAgreementReason?: string } | null | undefined, ended: boolean): Pick<JobView, "selfAgreement" | "selfAgreementReason"> {
  if (manifest?.selfAgreement) return { selfAgreement: manifest.selfAgreement, selfAgreementReason: null };
  return { selfAgreement: null, selfAgreementReason: manifest?.selfAgreementReason ?? (ended ? null : "the job has not ended") };
}

/** The boxes of an each-box job: those its captures are on, or what it asked for before it has any. */
function eachBoxOf(request: JobRequest, captures: CaptureEntry[]): JobView["eachBox"] {
  if (!request.eachBox) return null;
  return { boxes: captures.length ? new Set(captures.map((c) => c.box)).size : askedBoxes(request.boxes) };
}

function tallyOf(request: JobRequest, captures: CaptureEntry[]): Pick<JobView, "total" | "done" | "failed" | "skipped" | "remaining"> {
  const total = captures.length || captureCount(request);
  const done = captures.filter(finished).length;
  const having = (status: CaptureEntry["status"]): number => captures.filter((c) => c.status === status).length;
  return { total, done, failed: having("failed"), skipped: having("skipped"), remaining: total - done };
}

/** When the job should end, and how many of its captures wait for a box: an end that leaves those out would read as the job's, so none is said. */
function endOf(over: boolean, captures: CaptureEntry[], now: number, source?: string): Pick<JobView, "unplaced" | "estimatedFinish" | "estimate"> {
  const waiting = over ? 0 : unplaced(captures).length;
  const eta = over || waiting ? null : estimateFinish(captures, now);
  return { unplaced: waiting, estimatedFinish: isoOrNull(eta), estimate: estimateText(over, eta, waiting, source) };
}

/** What the view says of `--all-at-once` and `--same-box-as`. */
const pairingOf = (request: JobRequest, state: JobStateFile | null, sourceState: string = "unknown"): Pick<JobView, "allAtOnce" | "sameBoxAs" | "moved"> => ({
  allAtOnce: request.allAtOnce ? { reason: request.allAtOnceReason ?? null } : null,
  sameBoxAs: request.sameBoxAs === undefined ? null : { job: request.sameBoxAs, state: sourceState },
  moved: state?.moved ?? [],
});

/** One job as `status` shows it. PURE given what the store held. */
export function viewJob({ request, state, cancelled, beat, now, storeDir = STORE_DIR, queue = null, selfAgreement, sourceState }: {
  request: JobRequest; state: JobStateFile | null; cancelled: boolean; beat: ServiceBeat | null; now: number; storeDir?: string; queue?: QueueView | null;
  selfAgreement?: { selfAgreement: SelfAgreement | null; selfAgreementReason?: string } | null;
  /** The state of the job named by `--same-box-as`. */
  sourceState?: string;
}): JobView {
  const { state: jobState, reason, captures, dropped, startedAt, finishedAt } = state ?? NOT_STARTED;
  return {
    id: request.id, label: request.label, state: jobState, reason: reasonOf(reason, jobState, cancelled),
    submittedAt: request.submittedAt, startedAt, finishedAt: finishedAt ?? null,
    pages: request.pages.length, passes: request.passes, cases: request.cases?.length ?? null, kind: isFactsJob(request) ? "facts" : null, recaptureOf: request.recaptureOf ?? null, trial: request.trial ?? null,
    eachBox: eachBoxOf(request, captures), idle: idlingOf(state, now), ...pairingOf(request, state, sourceState),
    ...tallyOf(request, captures),
    boxes: boxProgress(captures),
    holding: holdingOf(request, state), awaiting: state?.awaiting ?? null,
    failedCaptures: failedCapturesOf(captures),
    dropped,
    stampMismatches: state ? stampMismatches(state) : [],
    ...endOf(isTerminal(jobState), captures, now, request.sameBoxAs),
    queue: jobState === "queued" && !cancelled ? queue : null,
    results: { location: resultsLocation(request.id, storeDir), fetch: `fleet job fetch ${request.id} --to <dir>` },
    service: serviceOf(beat, now),
    ...selfAgreementOfView(selfAgreement, isTerminal(jobState)),
  };
}

/** What a queued job shows: its place, when it should start, and who it waits on. */
export function queueLines(queue: QueueView | null): string[] {
  if (!queue) return [];
  const start = queue.estimatedStart ?? `unknown (${queue.estimateReason ?? "no reason given"})`;
  return [
    `place: ${queue.place ?? "?"} of ${queue.of}`,
    `estimated start: ${start}`,
    ...(queue.leftOut ?? []).map(({ box, reason }) => `  ${box} is left out: ${reason}`),
    ...(queue.leftOutUnread ? [`  why each box is left out cannot be told: ${queue.leftOutUnread}`] : []),
    ...(queue.waitingOn.length ? [`waiting on: ${queue.waitingOn.join(", ")}`] : []),
  ];
}

const moreBoxes = (count: number): string => `${count} more ${count === 1 ? "box" : "boxes"}`;

/** The boxes a job waits for and who holds them, in words, or null when it waits for none. */
export function waitsFor(awaiting: Awaiting | null | undefined): string | null {
  if (!awaiting) return null;
  const what = awaiting.boxes.length ? awaiting.boxes.join(", ") : moreBoxes(awaiting.count);
  return `${what}${awaiting.heldBy.length ? `, held by ${awaiting.heldBy.join(", ")}` : ""}`;
}

function awaitingLines(view: Pick<JobView, "awaiting" | "unplaced" | "sameBoxAs">): string[] {
  const waits = waitsFor(view.awaiting);
  return [...(waits ? [`waits for: ${waits}`] : []), ...(view.unplaced ? [waitForBox(view.unplaced, view.sameBoxAs?.job)] : [])];
}

const boxesWord = (count: number): string => count === 1 ? "box" : "boxes";

/** The one line `submit` prints once it has asked where the job stands (A11-1065). */
export function standingLine(view: JobView): string {
  const { holding } = view;
  if (view.state === "running") {
    const on = holding.of === null ? `${holding.on} ${boxesWord(holding.on)}` : `${holding.on} of ${holding.of} ${boxesWord(holding.of)}`;
    const waits = waitsFor(view.awaiting);
    return `running on ${on}${waits ? `; waits for ${waits}` : ""}${view.sameBoxAs ? `; same box as ${sameBoxWords(view.sameBoxAs)}` : ""}`;
  }
  if (view.state !== "queued") return `${view.state}${view.reason ? `: ${view.reason}` : ""}`;
  return queuedLine(view);
}

/** What `standingLine` says of a queued job. */
function queuedLine(view: JobView): string {
  const { holding, queue } = view;
  const on = holding.of === null ? "0 boxes" : `0 of ${holding.of} ${boxesWord(holding.of)}`;
  const place = queue?.place ? `, place ${queue.place} of ${queue.of}` : "";
  const held = queue?.heldBoxes?.length ? queue.heldBoxes.join(", ") : holding.of === null ? "boxes" : "its boxes";
  const idle = view.sameBoxAs ? `waits for ${sameBoxWords(view.sameBoxAs)}` : "its boxes are being woken and checked";
  const waits = queue?.waitingOn.length ? `waits for ${held}, held by ${queue.waitingOn.join(", ")}` : idle;
  const paired = view.sameBoxAs && queue?.waitingOn.length ? `; same box as ${sameBoxWords(view.sameBoxAs)}` : "";
  return `queued on ${on}${place}; ${waits}${paired}`;
}

const sameBoxWords = ({ job, state }: NonNullable<JobView["sameBoxAs"]>): string => `${job} (${state})`;

const movedLine = ({ page, pass, from, to, reason }: Moved): string =>
  `not on the same box: ${page} pass ${pass} was read by ${from ?? "no box"}, goes to ${to} (${reason})`;

/** The lines for `--all-at-once` and `--same-box-as`. A view from an older service has neither. */
function pairingLines(view: JobView): string[] {
  return [
    ...(view.allAtOnce ? [`all at once: ${view.allAtOnce.reason ?? "no reason was given"}`] : []),
    ...(view.sameBoxAs ? [`same box as: ${sameBoxWords(view.sameBoxAs)}`] : []),
    ...(view.moved ?? []).map(movedLine),
  ];
}

/** What a job's entries are called: a facts job reads boxes, the others capture pages. */
export const entryNoun = (view: Pick<JobView, "kind">): string => view.kind === "facts" ? "reads" : "captures";

const eachBoxShape = (pages: number, boxes: number | null): string =>
  `${pages} ${pages === 1 ? "page" : "pages"} on each ${boxes === null ? "ready box" : `of ${boxes} ${boxes === 1 ? "box" : "boxes"}`}`;

const shapeOf = (view: JobView): string =>
  view.eachBox ? eachBoxShape(view.pages, view.eachBox.boxes) : view.kind === "facts" ? `${view.total} ${view.total === 1 ? "box" : "boxes"}` : view.cases !== null ? `${view.cases} ${view.cases === 1 ? "case" : "cases"}` : `${view.pages} pages x ${view.passes} ${view.passes === 1 ? "pass" : "passes"}`;

const failedWhat = (view: JobView, f: JobView["failedCaptures"][number]): string =>
  view.kind === "facts" ? "the read" : f.case !== null ? `case ${f.case} (${f.page})` : `${f.page} pass ${f.pass}`;

const percent = ({ rate }: Rate): string => rate === null ? "n/a" : `${(rate * 100).toFixed(1)}%`;

/** How many causes `status` names; `--json` carries them all. */
const TOP_CAUSES = 5;

const incompleteSuffix = (report: SelfAgreement, channel: Channel): string => {
  const left = report.incomplete?.channels[channel];
  return left?.pages ? `, ${left.units} incomplete on ${left.pages} pages` : "";
};

/** One line, only for a job with an incomplete channel-page: the rows one pass did not reach, as a share of all units, in units, and how many channels on how many pages. */
const incompleteLine = (report: SelfAgreement): string[] => {
  const { incomplete } = report;
  if (!incomplete?.pages.length) return [];
  const share = incomplete.share === null ? "n/a" : `${(incomplete.share * 100).toFixed(2)}%`;
  const channelPages = incomplete.pages.reduce((n, p) => n + p.channels.length, 0);
  return [`incomplete (rows not reached): ${share} of units (${incomplete.units.toLocaleString("en-US")} units, ${channelPages} channels on ${incomplete.pages.length} pages)`];
};

/** The self-agreement lines of `status`: overall, each channel, the top causes. */
export function selfAgreementLines(view: Pick<JobView, "selfAgreement" | "selfAgreementReason">): string[] {
  const report = view.selfAgreement;
  if (!report) return view.selfAgreementReason ? [`self-agreement: none (${view.selfAgreementReason})`] : [];
  return [
    `self-agreement: ${percent(report.overall)} overall (${report.overall.agreed} of ${report.overall.units} units), ${report.pagesCompared} pages compared${report.notCompared.length ? `, ${report.notCompared.length} not compared` : ""}`,
    ...incompleteLine(report),
    ...CHANNELS.map((c) => `  ${c}: ${percent(report.channels[c])} (${report.channels[c].agreed}/${report.channels[c].units})${incompleteSuffix(report, c)}`),
    ...(report.causes.length ? ["top causes of difference:", ...report.causes.slice(0, TOP_CAUSES).map((c) => `  ${c.cause}${c.word ? ` (${c.word})` : ""} in ${c.channel}: ${c.units}`)] : []),
  ];
}

/** The lines `fleet job status` prints (and `wait` prints on a timeout). */
export function renderView(view: JobView): string[] {
  const lines = [
    `${view.id}  ${view.state}${view.reason ? ` (${view.reason})` : ""}  label ${view.label}`,
    ...queueLines(view.queue),
    ...pairingLines(view),
    ...(view.idle ? [idlingLine(view.idle)] : []),
    `${entryNoun(view)}: ${view.done} of ${view.total} done${view.failed ? `, ${view.failed} failed` : ""}${view.skipped ? `, ${view.skipped} skipped` : ""}, ${view.remaining} left  (${shapeOf(view)})`,
    ...(view.recaptureOf ? [`re-capture of: ${view.recaptureOf}`] : []),
    ...(view.trial ? [`trial: ${view.trial.package}@${view.trial.version} (worker code ${view.trial.code})${view.trial.nvda ? ` with NVDA ${view.trial.nvda}` : ""}`] : []),
    ...view.boxes.map((b) => `  ${b.box}: ${b.done}/${b.total}${b.failed ? ` (${b.failed} failed)` : ""}`),
    ...awaitingLines(view),
    ...view.dropped.map((d) => `  dropped ${d.box}: ${d.reason}`),
    ...(view.stampMismatches ?? []).map((line) => `  ${line}`),
    `estimated finish: ${view.estimate}`,
    `results: ${view.results.location}  (${view.results.fetch})`,
    ...selfAgreementLines(view),
  ];
  if (view.failedCaptures.length) {
    lines.push("failed captures:", ...view.failedCaptures.slice(0, 20).map((f) =>
      `  ${failedWhat(view, f)} on ${f.box}: ${f.error ?? `HTTP ${f.httpStatus}`}`));
    if (view.failedCaptures.length > 20) lines.push(`  ... and ${view.failedCaptures.length - 20} more (status --json lists all)`);
  }
  lines.push(view.service
    ? `service: ${view.service.alive ? "running" : "NOT RUNNING"}, commit ${view.service.commit.slice(0, 10)}, last beat ${view.service.heartbeatAt}`
    : `service: no heartbeat found (${SERVICE_CHECKOUT})`);
  return lines;
}

/** `what is left` for a timeout: the unfinished pages, per box, and how long the estimate says. */
export function leftLines(view: JobView, now: number): string[] {
  const left = view.boxes.filter((b) => b.done < b.total).map((b) => `${b.box} has ${b.total - b.done} of ${b.total} left`);
  const eta = view.estimatedFinish ? `, estimated to end in ${formatDuration(Date.parse(view.estimatedFinish) - now)}` : "";
  return [`${view.remaining} of ${view.total} ${entryNoun(view)} are left${eta}`, ...left];
}
