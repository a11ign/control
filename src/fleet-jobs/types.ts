import type { Trial } from "./trial.ts";

/** What a fleet job is on disk. Every file carries `version`; a version this code does not know fails the job and is never guessed at. */
export const STORE_VERSION = 1;
/** A job of cases, or a re-capture, is written as version 2: a service that reads only version 1 fails it by name and never captures its URLs as plain pages. */
export const CASE_STORE_VERSION = 2;
/** A facts job is written as version 3 (A11-283): a service that reads only versions 1 and 2 fails it by name and never runs it as a page job. */
export const FACTS_STORE_VERSION = 3;
/** A job with `--idle-before` or `--each-box` is written as version 4 (A11-1002): an older service fails it by name and never captures at once on boxes meant to be idle. */
export const IDLE_STORE_VERSION = 4;
/** A job with `--same-box-as` is written as version 5 (A11-1119): an older service fails it by name and never places its pages anywhere. */
export const SAME_BOX_STORE_VERSION = 5;
export type StoreVersion = typeof STORE_VERSION | typeof CASE_STORE_VERSION | typeof FACTS_STORE_VERSION | typeof IDLE_STORE_VERSION | typeof SAME_BOX_STORE_VERSION;
export const READABLE_VERSIONS: readonly number[] = [STORE_VERSION, CASE_STORE_VERSION, FACTS_STORE_VERSION, IDLE_STORE_VERSION, SAME_BOX_STORE_VERSION];

/** The `page` of a facts job's entries: one read of one box, which is not a page and is left out of the capture estimate. */
export const FACTS_PAGE = "facts";

export type JobState = "queued" | "running" | "done" | "failed" | "cancelled";
export const TERMINAL_STATES: readonly JobState[] = ["done", "failed", "cancelled"];
export const isTerminal = (state: JobState): boolean => TERMINAL_STATES.includes(state);

/** The boxes a job asked for: a number of them, every ready one, or these by name. */
export type BoxRequest = { kind: "count"; count: number } | { kind: "ready" } | { kind: "named"; names: string[] };

/** A freeze reference as `make_freeze.py` writes it; only the two fields the manifest names are required. */
export type Freeze = { commit: string; namedAt: string; [field: string]: unknown };

/**
 * One capture of a case job: its own URL, the worker's `/capture` body sent exactly (nothing is merged in), and the group that holds it to one box.
 * `attempt` is 1 unless the case was re-captured from an earlier job.
 */
export type CaseSpec = { id: string; url: string; body: Record<string, unknown>; group?: string; attempt?: number };

/** What a group asks of the service. `box` is set only by a re-capture, which pins the group to the box it was captured on. */
export type GroupSpec = {
  /** Skip the group when every named `/health` environment field reads as given on its box (an absent field reads as null). */
  skipWhen?: { environment: Record<string, unknown> };
  box?: string;
};

/** `request.json`: written once by `submit`, never again. A job of `cases` has no pages, one pass and an empty body. */
export type JobRequest = {
  version: StoreVersion;
  id: string;
  label: string;
  pages: string[];
  boxes: BoxRequest;
  passes: number;
  /** The worker's own `/capture` body, minus `url` and `captureId`, which are the service's. */
  body: Record<string, unknown>;
  freeze: Freeze | null;
  submittedBy: string;
  submittedAt: string;
  cases?: CaseSpec[];
  groups?: Record<string, GroupSpec>;
  /** The job whose cases this one captures again. */
  recaptureOf?: string;
  /** `fleet capture submit --every-box`: the job fails when a named box does not wake, where it would otherwise run on the others (A11-834). */
  everyBox?: true;
  /** `--all-at-once`: the job starts only when it has every box it asked for, where it would otherwise start on the free ones (A11-1065). */
  allAtOnce?: true;
  /** Why `--all-at-once` was asked for. Absent from a job stored before a reason was required (A11-1119). */
  allAtOnceReason?: string;
  /** `--same-box-as`: the job whose boxes each page and pass of this one goes to (A11-1119). `boxes` is then a copy of that job's, and nothing books from it. */
  sameBoxAs?: string;
  /** `--idle-before`: the minutes the job holds its boxes and sends them nothing before its first capture (A11-1002). */
  idleBefore?: number;
  /** `--each-box`: every page is captured once on each of the job's boxes, and a capture never moves to another box (A11-1002). */
  eachBox?: true;
  /** `"facts"`: the job reads each box's hardware instead of capturing pages. It has named boxes or a count, no pages, one pass and an empty body. */
  kind?: "facts";
  /** A candidate worker release the named boxes carry for this job (A11-673): the job may use boxes that differ from the manifest in that release's code, and no other job may. */
  trial?: Trial;
};

export const isFactsJob = (request: Pick<JobRequest, "kind">): boolean => request.kind === "facts";

/** How many boxes a job asked for, or null for `ready`, whose number is not known until it starts. */
export const askedBoxes = (boxes: BoxRequest): number | null => boxes.kind === "named" ? boxes.names.length : boxes.kind === "count" ? boxes.count : null;

/** How many captures a job asks for: its cases, its pages on every pass or box, or one read per box of a facts job. */
export const captureCount = (request: Pick<JobRequest, "pages" | "passes" | "cases"> & Partial<Pick<JobRequest, "kind" | "boxes" | "eachBox">>): number => {
  const boxes = request.boxes ? askedBoxes(request.boxes) : null;
  if (isFactsJob(request)) return boxes ?? 0;
  if (request.cases) return request.cases.length;
  return request.pages.length * (request.eachBox ? boxes ?? 1 : request.passes);
};

export type CaptureStatus = "pending" | "dispatched" | "done" | "failed" | "skipped";

/** One page on one pass (or one case), and where it is. `file` is its record under `results/`. For a case, `page` is its URL. */
export type CaptureEntry = {
  page: string;
  pass: number;
  case?: string;
  group?: string;
  attempt?: number;
  file: string;
  box: string;
  status: CaptureStatus;
  startedAt?: string;
  finishedAt?: string;
  /** What the capture itself said made it (`capture.environment`, A11-983). Absent when it said neither, and on a state file from before these were kept. */
  workerCode?: string;
  captureProtocol?: number;
  /** The HTTP status the worker answered, or 0 for a connection that failed. */
  httpStatus?: number;
  error?: string;
  note?: string;
  /**
   * Each time a box refused this capture (429), timed out on it before the deadline, or had a foreign window in front (`fault`), and it went back to the
   * queue. No record is written for a bounce.
   */
  bounces?: { box: string; at: string; reason: string; fault?: string }[];
};

/** What a box's `/health` said when the job started, kept for the manifest. */
export type BoxReading = { code: unknown; environment: Record<string, unknown> | null; policy: Record<string, unknown> | null };

/** When a job's boxes are idle before its first capture: `from` the last thing sent to them, `until` the first that may be. */
export type IdleWindow = { minutes: number; from: string; until: string };

/** `count` boxes are waited for; `boxes` names them for a job that named its boxes, and is empty for a count. */
export type Awaiting = { count: number; boxes: string[]; heldBy: string[] };

/** A capture of a `--same-box-as` job that is not on the box that read it in the other job; `from` is null when no box had. */
export type Moved = { page: string; pass: number; from: string | null; to: string; reason: string };

/** `state.json`: written only by the service. A job with a `request.json` and no `state.json` is `queued`. */
export type JobStateFile = {
  version: StoreVersion;
  state: Exclude<JobState, "queued">;
  /** Why a job failed or was cancelled. */
  reason?: string;
  boxes: string[];
  readings: Record<string, BoxReading | null>;
  dropped: { box: string; reason: string }[];
  captures: CaptureEntry[];
  notes: string[];
  /** The captures of a `--same-box-as` job that went to another box than the one that read them. */
  moved?: Moved[];
  /** When each box that joined a running job did so (A11-1065). */
  joinedAt?: Record<string, string>;
  /** The boxes a running job still waits for, and who holds them; absent when it waits for none. */
  awaiting?: Awaiting;
  /** Set when a running job stopped waiting for boxes that nothing holds and none of which it can use. */
  stoppedWaiting?: true;
  /** Set when a job with `idleBefore` starts, before it waits, and kept: it is the evidence that its captures were made on idle boxes. */
  idle?: IdleWindow;
  startedAt: string | null;
  finishedAt?: string;
};

/** A capture's record under `results/`: the shape `q3/fleet_capture.mjs` writes, naming the worker and never its address. */
export type CaptureRecord = { capturedAt: string; worker: string; status: number; capture: unknown; note?: string };

export type Box = { name: string; url: string };
