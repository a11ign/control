import { buildManifest, selfAgreementField, stampOf } from "./manifest.ts";
import type { PinsReading } from "./manifest.ts";
import { SKIPPED, reassignGroups, skipMatchingGroups } from "./cases.ts";
import { HANDED_ON_FAULT, causedByPage, mayBeThePages, metForeignWindow } from "./page-faults.ts";
import { UNPLACED, passesRefusal, planCaptures, planCases, planEachBox, planFacts, reassign, staysOnItsBox } from "./plan.ts";
import { hadBoxes, roomFor, shareWith, startsOnAny, unplaced, wantedAfter, wantedBy } from "./partial-start.ts";
import type { Wanted } from "./partial-start.ts";
import { followerCaptures, putOn, sameBox, sourceOf, takeBack } from "./same-box.ts";
import type { SameBox } from "./same-box.ts";
import { captureSent, idleFrom, waitOutIdle } from "./idle.ts";
import type { Holding } from "./idle.ts";
import { holderOf } from "./claims.ts";
import type { Availability, BoxClaims, Queued, Waiting } from "./claims.ts";
import { cannotUse } from "./cannot-use.ts";
import { idleFleetOf } from "./idle-boxes.ts";
import type { IdleFleet } from "./idle-boxes.ts";
import type { BoxResolver, Choose, Chosen, DroppedBox } from "./boxes.ts";
import type { DriftFields, DriftReader } from "./drift.ts";
import { NVDA_FIELD, WORKER_CODE_FIELD, trialBoxRefusal } from "./trial.ts";
import type { Trial } from "./trial.ts";
import { workerTrialsOf } from "../fleet-trials.ts";
import type { TrialRecord, TrialsRead } from "../fleet-trials.ts";
import type { JobStore } from "./store.ts";
import type { Awaiting, Box, BoxReading, CaptureEntry, CaptureRecord, JobRequest, JobStateFile } from "./types.ts";
import { FACTS_STORE_VERSION, isFactsJob, isTerminal } from "./types.ts";
import { factsFilePath, recordAttempt } from "../fleet-facts/facts-file.ts";
import type { Attempt } from "../fleet-facts/facts-file.ts";
import { parseFacts } from "../fleet-facts/parse.ts";
import type { PlayRead } from "../fleet-facts/play-result.ts";
import type { BoxFacts, FactsRecord } from "../fleet-facts/types.ts";
import { estimateFinish } from "./view.ts";
import { formatDuration } from "./duration.ts";
import { RENEW_EVERY_MS } from "../fleet-leases/types.ts";

export type CaptureResult = { status: number; json?: unknown; text?: string };
export type Health = { busy?: boolean; reason?: unknown; code?: unknown; environment?: Record<string, unknown> | null; policy?: Record<string, unknown> | null };

export type RunnerDeps = {
  store: JobStore;
  claims: BoxClaims;
  boxes: BoxResolver;
  /** One capture on one box: the worker's own `/capture`, with `url` set. Rejects on a transport failure. */
  capture: (box: Box, body: Record<string, unknown>) => Promise<CaptureResult>;
  health: (box: Box) => Promise<Health | null>;
  pins: () => PinsReading;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  /** How long a job that could not start waits before it asks again. Every ask can wake boxes, so it is not every tick. */
  retryQueuedMs?: number;
  /** How long a `ready` or count job may wait with no box it can use and nothing held (A11-766) before it fails naming the last reason. */
  noBoxWaitMs?: number;
  /** After a restart, how long to wait for a box still finishing the capture the dead service sent it. */
  busyWaitMs?: number;
  busyPollMs?: number;
  /** Consecutive failed captures after which a box leaves its job (the fleet's eviction count). */
  evictAfter?: number;
  /** The boxes the hourly drift check says are off the manifest, with what differs. A box in it leaves every running job and is not offered to a new one. */
  drift?: DriftReader;
  /** The fields each drifting box differs in. A trial job reads it to see that the worker code is a box's only difference; without it no trial box is accepted. */
  driftFields?: DriftFields;
  /** The control plane's trial records (A11-983). A job without `--trial` is given no box that has one, and leaves one it holds. */
  trials?: () => TrialsRead;
  /** How often a running job renews its lease and a queued job its place. A holder that stops renewing frees its boxes at the lease's grace. */
  renewEveryMs?: number;
  /** One facts read of one box (A11-283): wake it, run the read-only play, and return what the play said. Rejects with the reason when the box cannot be read. */
  readFacts?: (box: Box) => Promise<PlayRead>;
  /** The facts file a facts job writes: the job service is its only writer. */
  factsFile?: string;
};

/** Two hours: the `until` a worker declares on a fleet job, and the grace a trial's owner has, so a trial that ends normally frees its boxes inside it. */
export const NO_BOX_WAIT_MS = 2 * 60 * 60 * 1000;
/**
 * How long the service gives one capture, and how long it waits for a box still busy with one. Above the 780 s a worker may take to answer: its 720 s hard
 * timeout and 60 s of desktop preparation (A11-1071). `TimeoutStopSec` in the unit is above this.
 */
export const CAPTURE_LIMIT_MS = 820_000;
export const RE_CAPTURED = "re-captured after a service restart";
export { SKIPPED };

/**
 * What a capture came to, as the box's own doing or the page's. `refused` (HTTP 429: the worker answers it only for "a capture is already in progress") and
 * `timed-out` (a client rejection before the hard deadline) say the box is busy or slow: the page is not lost. `box-failed` is a 5xx or no answer, but a
 * 5xx whose body says the page caused it is `page-failed` (`causedByPage`), and one that says a foreign window was in front is `foreign-window`: the box's
 * fault, and the page is given one more try, on another box when there is one. `either-failed` is a 5xx that may be the page's or the box's
 * (`mayBeThePages`).
 */
export type Outcome = "done" | "page-failed" | "either-failed" | "refused" | "timed-out" | "box-failed" | "foreign-window";

const TIMEOUT_CODES: readonly string[] = ["ETIMEDOUT", "CAPTURE_LOST", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"];
/** The capture client's own hard deadline: the one rejection that abandons a capture. */
const HARD_DEADLINE = /did not finish within/;

/** Classify one capture: the worker's status and answer body, or the rejection when it had none. PURE. */
export function outcomeOf(status: number, error?: { code?: unknown; message?: unknown }, body?: unknown): Outcome {
  if (error) {
    const timedOut = typeof error.code === "string" && TIMEOUT_CODES.includes(error.code) && !HARD_DEADLINE.test(String(error.message ?? ""));
    return timedOut ? "timed-out" : "box-failed";
  }
  if (status >= 200 && status < 300) return "done";
  if (status === 429) return "refused";
  if (status >= 500) return outcomeOfServerError(body);
  return status === 0 ? "box-failed" : "page-failed";
}

/** Whose a 5xx is, by what its answer body says. One that says nothing is the box's. */
function outcomeOfServerError(body: unknown): Outcome {
  if (metForeignWindow(body)) return "foreign-window";
  if (mayBeThePages(body)) return "either-failed";
  return causedByPage(body) ? "page-failed" : "box-failed";
}

/**
 * A box's count of consecutive faults after one capture. A page's failure neither adds to it nor resets it: it says nothing about the box. An
 * `either-failed` gets here only once it is known to be the box's.
 */
function streakAfter(outcome: Outcome, before: number): number {
  if (outcome === "page-failed") return before;
  return outcome === "done" || outcome === "refused" || outcome === "timed-out" ? 0 : before + 1;
}

/** What "the same page" is: the case of a case job, else the page. */
const samePageKey = (entry: CaptureEntry): string => entry.case ?? entry.page;

const capturedOnAnotherBox = (captures: CaptureEntry[], failed: CaptureEntry): boolean =>
  captures.some((c) => c.status === "done" && c.box !== failed.box && samePageKey(c) === samePageKey(failed));

/** Consecutive refusals, timeouts or foreign windows after which a box leaves its job. */
const REFUSED_LIMIT = 2;

/** Where a job's pages can go now. `followerHasBoxes`: a job following this one holds one of its boxes, so a page may wait for it (A11-1119). */
type HandOn = { live: string[]; followerHasBoxes: boolean };
const onTo = (live: string[], followerHasBoxes = false): HandOn => ({ live, followerHasBoxes });

type Run = {
  id: string; request: JobRequest; state: JobStateFile; boxes: Map<string, Box>; streak: Map<string, number>; released: Set<string>;
  /** Each box's consecutive refusals, timeouts and foreign windows. */
  refusals: Map<string, Refusal[]>;
  /**
   * Each box's `either-failed` captures that no other box has captured yet, so they are not counted (A11-1071). Its next success forgets them. In memory,
   * as `streak` is.
   */
  unproven: Map<string, CaptureEntry[]>;
  /** Ends the loop's wait for a capture: the tick may have changed the job. */
  wake?: () => void;
};

type Bounce = { outcome: "refused" | "timed-out" | "foreign-window"; reason: string };
/** One of a box's consecutive refusals. A foreign window keeps its page. */
type Refusal = { why: string; windowOn?: string };

const WHY: Record<Bounce["outcome"], string> = { refused: "refused", "timed-out": "timed out before the deadline", "foreign-window": "a foreign window" };

/** Whether this capture has already been handed on for a foreign window: it is only once. */
const handedOnForWindow = (entry: CaptureEntry): boolean => (entry.bounces ?? []).some((b) => b.fault === HANDED_ON_FAULT.FOREIGN_WINDOW);

/** Why a box with a row of these leaves its job. The last window is named: the box's `/health` says nothing of one. */
function refusingReason(row: Refusal[], health: Health | null): string {
  const windows = row.filter((refusal) => refusal.windowOn !== undefined);
  const what = windows.length ? "refused, timed out or met a foreign window" : "refused or timed out";
  const named = windows.length ? `; the last window: ${windows.at(-1)!.why}` : "";
  const said = typeof health?.reason === "string" && health.reason ? health.reason : health ? "no reason given" : "no answer";
  return `${row.length} captures in a row were ${what}; health: ${said}${named}`;
}

const leftTheFleet = (box: string, why: string): string => `${box} left the fleet: ${why}`;

/** Why a facts entry failed, or null when it did not: the read's own failure, the facts file's, or both. A box that was read but not filed is still a failed entry. */
const entryError = (box: string, outcome: { facts: BoxFacts } | { error: string }, notFiled: string | null): string | null => {
  if ("facts" in outcome) return notFiled === null ? null : `${box} was read but ${notFiled}`;
  return notFiled === null ? outcome.error : `${outcome.error}; ${notFiled}`;
};

/** What a queued job starts on: the boxes that woke, the ones that did not, and what to say of them. */
type Start = { boxes: Box[]; dropped: DroppedBox[]; notes: string[] };

/**
 * Whether what other jobs hold can be why this job got no box. A named job waits only for a box of its own: a held box it did not name frees nothing it
 * asked for, so a named box that did not wake fails it now.
 */
const holdsItBack = ({ boxes }: JobRequest, held: string[]): boolean =>
  boxes.kind === "named" ? boxes.names.some((name) => held.includes(name)) : held.length > 0;

/** The boxes others have (`held`), all the job may not be given (`unusable`), and what a refusal adds about trials. */
type Pool = { held: string[]; unusable: Set<string>; onTrial: Record<string, string>; trialNotes: string };

/** Why a job that named its boxes cannot have them: one is on a trial, or differs from the manifest. */
function namedUnfit({ boxes }: JobRequest, onTrial: Record<string, string>, drifting: Record<string, string>): string | null {
  if (boxes.kind !== "named") return null;
  const why = (unfit: Record<string, string>): string => boxes.names.filter((name) => unfit[name]).map((name) => `${name} is ${unfit[name]}`).join("; ");
  const trialled = why(onTrial);
  if (trialled) return trialled;
  const drifted = why(drifting);
  return drifted ? `${drifted}: a box that differs from the manifest is out of capture` : null;
}

/**
 * Whether a job that takes its boxes together, and names none, was given fewer than one for each of its passes. A `ready` job given no box at all is
 * short too, whatever its passes: its boxes may be asleep. So is a count of two or more passes. A trial job given none keeps the reason its boxes were
 * refused for.
 */
const shortOfPasses = (request: JobRequest, choice: Choose): boolean => {
  if (startsOnAny(request) || request.boxes.kind === "named" || isFactsJob(request)) return false;
  if ("refusal" in choice) return (request.boxes.kind === "ready" || request.passes > 1) && !request.trial;
  return passesRefusal(choice.chosen.boxes.length + choice.chosen.dropped.length, request.passes) !== null;
};

/** Whether a short job may wake boxes: a `ready` one, unless its proof is about the boxes that are on (`--each-box`, `--idle-before`). */
const wakesForPasses = ({ boxes, eachBox, idleBefore }: JobRequest): boolean => boxes.kind === "ready" && !eachBox && idleBefore === undefined;

/** Whether a sleeping box may qualify for a trial once it answers: the drift record holds nothing against it that a trial does not allow. */
const mayQualify = (fields: string[] = []): boolean => fields.every((field) => field === WORKER_CODE_FIELD || field === NVDA_FIELD);

/** Why a job short of boxes did not start, for its log and for the reason it fails with. */
const shortWords = (choice: Choose, passes: number): string =>
  "refusal" in choice ? choice.refusal : `${choice.chosen.boxes.length} of the ${passes} boxes its passes need could be had`;

/** Short of ready boxes, a job waits for the held ones. A count short only because a chosen box did not wake runs on the rest. */
const shortOfReadyBoxes = ({ boxes: asked }: JobRequest, { boxes, dropped, short }: Chosen): boolean =>
  short && !(asked.kind === "count" && boxes.length + dropped.length >= asked.count);

const sameBoxes = (a: string[], b: string[]): boolean => a.length === b.length && a.every((box) => b.includes(box));

/** `trialBoxRefusal` of one box from its drift fields and its own `/health` reading. */
function trialRefusalOf(box: string, fields: Record<string, string[]>, reading: BoxReading | null | undefined, trial: Trial): string | null {
  return trialBoxRefusal({ box, fields: fields[box] ?? [], code: reading?.code ?? null, nvda: reading?.environment?.screenReaderVersion, trial });
}

/** Why a job without `--trial` may not use a box that has this record. */
const onTrialReason = ({ owner, release, startedAt }: TrialRecord): string =>
  `on ${owner}'s trial of ${release} since ${startedAt}; put it back with pnpm run fleet:deploy`;

/** What a join found: boxes that woke and may be taken, and ones the job gives up on, with why. */
type Joiners = { boxes: Box[]; dropped: { box: string; reason: string }[] };
/** Joiners with what each one's `/health` said before it was taken. */
type ReadJoiners = Joiners & { readings: Record<string, BoxReading | null> };

function planOf(request: JobRequest, names: string[], holdBack: boolean): CaptureEntry[] {
  if (isFactsJob(request)) return planFacts(names);
  if (request.cases) return planCases(request.cases, request.groups ?? {}, names);
  return request.eachBox ? planEachBox(request.pages, names) : planCaptures(request.pages, names, request.passes, holdBack);
}

const heldByWords = (heldBy: Record<string, string[]>, is: string = "is held by"): string =>
  Object.entries(heldBy).map(([box, holders]) => `${box} ${is} ${holders.join(", ")}`).join(", ");

const errorOf = (capture: unknown, status: number): string => {
  const error = (capture as { error?: unknown } | null)?.error;
  return typeof error === "string" && error ? error.slice(0, 300) : `HTTP ${status}`;
};

/**
 * THE SERVICE LOOP. It scans the store for jobs, starts the queued ones when their boxes are free, and runs each started job's captures, one at a
 * time per box. Every change a job goes through is written to `state.json` BEFORE the next thing is done, so a kill at any point leaves a store
 * the next start can read: a capture marked `dispatched` is one the dead service had sent, and `tick` takes it again.
 */
export class Runner {
  private readonly runs = new Map<string, Promise<void>>();
  private readonly running = new Map<string, Run>();
  private lastRenewAt = Number.NEGATIVE_INFINITY;
  private renewDue = false;
  private readonly retryAt = new Map<string, number>();
  /** When each queued job was first seen with no box it could use and nothing held. In memory: a restart only lengthens the wait. */
  private readonly noBoxSince = new Map<string, number>();
  /** The named boxes a queued job found free and could not wake, with why, while it waits for others (A11-1065). In memory: a restart costs one more wake. */
  private readonly unwoken = new Map<string, Map<string, string>>();
  /**
   * The free boxes each count job's last look could have had and did not get: not ready, busy or warming (A11-1114). Kept apart from what the records
   * say, forgotten at the next look and once a box is leased. In memory: a restart costs one look.
   */
  private readonly passedOver = new Map<string, Set<string>>();
  /** The inventory as this tick first read it for the waiting places: it is read over SSH, and every queued job is looked at every tick. */
  private boxesRead: IdleFleet["boxes"] | null = null;
  private stopping = false;
  private ticking = false;
  private readonly d: Required<RunnerDeps>;

  constructor(deps: RunnerDeps) {
    this.d = {
      now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log: () => {},
      retryQueuedMs: 15_000, noBoxWaitMs: NO_BOX_WAIT_MS, busyWaitMs: CAPTURE_LIMIT_MS, busyPollMs: 5_000, evictAfter: 3, drift: () => ({}), driftFields: () => ({}), trials: () => ({ records: [] }), renewEveryMs: RENEW_EVERY_MS,
      readFacts: async () => { throw new Error("this service has no facts reader"); }, factsFile: factsFilePath(), ...deps,
    };
  }

  private iso = (): string => new Date(this.d.now()).toISOString();

  /** One pass over the store. Jobs are looked at oldest first, and a pass never overlaps the one before it. */
  async tick(): Promise<void> {
    if (this.ticking || this.stopping) return;
    this.ticking = true;
    this.boxesRead = null;
    try {
      this.renewDue = this.d.now() - this.lastRenewAt >= this.d.renewEveryMs;
      if (this.renewDue) { this.lastRenewAt = this.d.now(); this.renewRunning(); }
      for (const id of this.d.store.list()) {
        if (this.stopping) break;
        const run = this.running.get(id);
        // Running jobs are looked at in the same pass, oldest first among all, so a box goes to the oldest job that can use it.
        try { await (this.runs.has(id) ? this.join(run) : this.consider(id)); } catch (error) { this.d.log(`${id}: ${(error as Error).message}`); }
        run?.wake?.();
      }
    } finally { this.ticking = false; }
  }

  /** Stop dispatching, let every capture in flight end and be recorded, and return. What is still pending is resumed by the next start. */
  async stop(): Promise<void> {
    this.stopping = true;
    for (const run of this.running.values()) run.wake?.();
    await Promise.all(this.runs.values());
  }

  /** Resolves when every job started so far has ended (or been stopped). For tests and for `stop`. */
  async settled(): Promise<void> { await Promise.all(this.runs.values()); }

  private async consider(id: string): Promise<void> {
    const { store } = this.d;
    const request = store.readRequest(id);
    const state = store.readState(id);
    if (state && !state.ok) { store.failUnreadable(id, state.reason, this.iso()); this.d.log(`${id}: failed, ${state.reason}`); return; }
    if (request && !request.ok) {
      if (!state) { store.failUnreadable(id, request.reason, this.iso()); this.d.log(`${id}: failed, ${request.reason}`); }
      return;
    }
    if (!request) return;
    if (!state) return request.value.sameBoxAs === undefined ? this.startQueued(request.value) : this.startFollower(request.value, request.value.sameBoxAs);
    if (state.value.state === "running") return this.resumeRunning(request.value, state.value);
  }

  /** Whether job `id` asked for boxes too recently to ask again: every ask can wake boxes. */
  private notYet(id: string): boolean { return (this.retryAt.get(id) ?? 0) > this.d.now(); }

  private later(id: string): void { this.retryAt.set(id, this.d.now() + this.d.retryQueuedMs); }

  /** A queued job takes its place, or is ended without one: true when it may go on to ask for boxes. */
  private async enterQueue(request: JobRequest): Promise<boolean> {
    if (this.d.store.isCancelled(request.id)) { this.endUnstarted(request, "cancelled", "cancelled before it started"); return false; }
    // `kind` is the submit's to set: a facts job is store version 3 and a version-3 request is a facts job. One that says otherwise is not run as either.
    if (isFactsJob(request) !== (request.version === FACTS_STORE_VERSION)) {
      this.endUnstarted(request, "failed", `request.json is ${isFactsJob(request) ? "a facts job" : "not a facts job"} at store version ${request.version}: a facts job is version ${FACTS_STORE_VERSION}`);
      return false;
    }
    this.keepQueued(request);
    await this.refreshPlaces();
    return true;
  }

  /**
   * A queued job joins the ledger's queue at its submission time, and starts only when the ledger says it holds the turn for boxes it can have. A job
   * that is not at the head of its boxes costs one read of the ledger, and wakes nothing.
   */
  private async startQueued(request: JobRequest): Promise<void> {
    const id = request.id;
    if (!(await this.enterQueue(request))) return;
    const standing = this.d.claims.availability(id);
    if (!standing.grantable) { this.noBoxSince.delete(id); return; }
    if ((this.retryAt.get(id) ?? 0) > this.d.now()) return;
    const outcome = await this.boxesFor(request, standing);
    if ("wait" in outcome) return this.later(id);
    if ("fail" in outcome) return this.endUnstarted(request, "failed", outcome.fail);
    const { boxes, dropped, notes } = outcome;
    const names = boxes.map((b) => b.name);
    // A box that did not wake is planned with the others and then left, so its work moves as a box's does that goes mid-job. A facts read cannot move.
    const planned = isFactsJob(request) ? names : [...names, ...dropped.map((b) => b.name)];
    const gaveUp = this.takeGivenUp(id, planned);
    const holdBack = wantedAfter(request, [...planned, ...gaveUp.map((g) => g.box)]).count > 0;
    const readings = await this.readingsAtStart(request, boxes);
    // A stop came while the boxes woke: this service starts no job, and the next one takes it from the queue (A11-1068).
    if (this.stopping) return this.letGo(id);
    const state: JobStateFile = {
      version: request.version, state: "running", boxes: planned, readings: { ...readings, ...Object.fromEntries(dropped.map((b) => [b.name, null])) },
      dropped: [...dropped.map((b) => ({ box: b.name, reason: b.reason })), ...gaveUp], notes, captures: planOf(request, planned, holdBack), startedAt: this.iso(),
      // Taken after the `/health` reads above: they are the last thing sent to the boxes until the idle ends.
      ...(request.idleBefore ? { idle: idleFrom(request.idleBefore, this.d.now()) } : {}),
    };
    if (!isFactsJob(request)) for (const box of dropped) this.moveOff(request, state, box.name, names);
    for (const { box, reason } of state.dropped) this.d.log(`${id}: ${box} dropped: ${reason}`);
    this.d.store.writeState(id, state);
    this.launch({ id, request, state, boxes: new Map(boxes.map((b) => [b.name, b])), streak: new Map(), refusals: new Map(), unproven: new Map(), released: new Set() });
  }

  /** What a queued follower can do now, without the boxes it has given up on. */
  private followerPlan(request: JobRequest, source: string): SameBox {
    const gone = [...(this.unwoken.get(request.id) ?? [])].map(([box, reason]) => ({ box, reason }));
    return sameBox(sourceOf(this.d.store, source), { captures: followerCaptures(request.pages, request.passes), dropped: gone });
  }

  /** A `--same-box-as` job stays queued until it can take a first box on which the other job is done. */
  private async startFollower(request: JobRequest, source: string): Promise<void> {
    const id = request.id;
    if (!(await this.enterQueue(request))) return;
    const plan = this.followerPlan(request, source);
    if (plan.stranded) return this.endUnstarted(request, "failed", `no box was left to capture it (${plan.stranded})`);
    this.nameInPlace(request, plan.wanted);
    const held = await this.heldFrom(this.d.claims.availability(id));
    if (held === null) return;
    const candidates = [...new Set(plan.ready.map((p) => p.box))].filter((box) => !held.includes(box));
    if (!candidates.length || this.notYet(id)) return;
    this.later(id);
    const found = await this.followerJoiners(request, candidates, held);
    if (found === null) return;
    this.giveUpQueued(id, found.dropped);
    // Waking them takes minutes, in which a box may have been put back that an older job now reserves.
    await this.refreshPlaces();
    const onTrial = this.onTrialFor(request);
    // A stop came while the boxes woke: this service starts no job (A11-1068).
    if (this.stopping) return this.letGo(id);
    const taking = found.boxes.filter((box) => !onTrial?.[box.name]);
    if (onTrial === null || !taking.length || !this.d.claims.take(id, taking.map((b) => b.name)).claimed) return;
    this.retryAt.delete(id);
    this.launchFollower(request, source, taking, found.readings);
  }

  private giveUpQueued(id: string, dropped: { box: string; reason: string }[]): void {
    if (!dropped.length) return;
    this.unwoken.set(id, new Map([...(this.unwoken.get(id) ?? []), ...dropped.map((d) => [d.box, d.reason] as const)]));
  }

  /** A follower's place names `wanted`, written only when it says something else. */
  private nameInPlace(request: JobRequest, wanted: string[]): void {
    const entry = this.d.claims.waiting(request.id);
    if (!entry || !("named" in entry.want) || !sameBoxes(entry.want.named, wanted)) this.d.claims.enqueue(request, { want: { named: wanted } });
  }

  private launchFollower(request: JobRequest, source: string, boxes: Box[], readings: Record<string, BoxReading | null>): void {
    const id = request.id;
    const names = boxes.map((b) => b.name);
    const dropped = this.takeGivenUp(id, names);
    const state: JobStateFile = {
      version: request.version, state: "running", boxes: names, readings: Object.fromEntries(names.map((name) => [name, readings[name] ?? null])),
      dropped, notes: [], captures: followerCaptures(request.pages, request.passes), startedAt: this.iso(),
    };
    putOn(state, sameBox(sourceOf(this.d.store, source), state).ready.filter((p) => names.includes(p.box)));
    for (const { box, reason } of dropped) this.d.log(`${id}: ${box} dropped: ${reason}`);
    this.d.store.writeState(id, state);
    this.launch({ id, request, state, boxes: new Map(boxes.map((b) => [b.name, b])), streak: new Map(), refusals: new Map(), unproven: new Map(), released: new Set() });
  }

  /** The boxes a job may not have now, or null when the fleet cannot be read or the job is not the one to take any. */
  private async heldFrom(standing: Availability): Promise<string[] | null> {
    if (!standing.grantable) return null;
    const reserved = await this.reservedFrom(standing);
    return reserved === null ? null : [...Object.keys(standing.excluded), ...reserved];
  }

  /** The boxes of `candidates` a follower could take now, woken and judged, and the ones it gives up on. Nothing is taken. */
  private async followerJoiners(request: JobRequest, candidates: string[], held: string[]): Promise<ReadJoiners | null> {
    const drifting = this.driftFor(request);
    const onTrial = this.onTrialFor(request);
    if (drifting === null || onTrial === null) return null;
    // A trial job's boxes differ from the manifest in the code it came to try: `judgeJoiners` judges them against the release.
    if (request.trial) for (const name of candidates) delete drifting[name];
    const found = await this.namedJoiners(request, candidates, held, { unfit: { ...drifting, ...onTrial } });
    return found && this.readJoiners(request, found);
  }

  /** The boxes a queued job gave up on that it does not start with, forgotten as it starts. */
  private takeGivenUp(id: string, planned: string[]): { box: string; reason: string }[] {
    const gone = [...(this.unwoken.get(id) ?? [])];
    this.unwoken.delete(id);
    return gone.filter(([box]) => !planned.includes(box)).map(([box, reason]) => ({ box, reason }));
  }

  /** A facts job's boxes are asleep until each read wakes it, so there is no `/health` to read at the start. */
  private async readingsAtStart(request: JobRequest, boxes: Box[]): Promise<Record<string, BoxReading | null>> {
    if (isFactsJob(request)) return {};
    return Object.fromEntries(await Promise.all(boxes.map(async (box) => [box.name, await this.read(box)] as const)));
  }

  /** In the queue, and not out of it by a wipe or a lapse: a job with no place joins again, keeping its time. Every `renewEveryMs` the place is renewed. */
  private keepQueued(request: JobRequest, renew: boolean = this.renewDue): void {
    const { claims } = this.d;
    if (claims.place(request.id) === null) {
      // A lease with no waiter and no state is a take the service died after: it is this job's own, so it is let go and the job queues again.
      if (claims.holds(request.id)) claims.release(request.id);
      claims.enqueue(request, this.queuedWaiting(request));
    } else if (startsOnAny(request) && claims.holds(request.id)) {
      // A job that takes some of its boxes keeps its place beside the lease, so the same death leaves both.
      claims.release(request.id);
      claims.enqueue(request, this.queuedWaiting(request));
    } else if (renew) claims.renew(request.id, null);
  }

  /** What a queued job's entry asks for when it is written again: everything, but the named boxes it has given up on. */
  private queuedWaiting(request: JobRequest): Waiting | undefined {
    if (request.sameBoxAs !== undefined) return { want: { named: this.followerPlan(request, request.sameBoxAs).wanted } };
    const gone = this.unwoken.get(request.id);
    const { boxes } = request;
    return gone && boxes.kind === "named" ? { want: { named: boxes.names.filter((name) => !gone.has(name)) } } : undefined;
  }

  /**
   * The tick waits while `choose` boots its boxes, past the ledger's grace for a box that never comes up. Meanwhile a timer renews what the tick would
   * have: every running job's lease and every queued job's place, or this job could not take its boxes and auto-off would not see the others.
   */
  private async whileRenewing<T>(work: () => Promise<T>): Promise<T> {
    const renewing = setInterval(() => { this.renewRunning(); this.renewQueued(); }, this.d.renewEveryMs);
    try { return await work(); } finally { clearInterval(renewing); }
  }

  private renewQueued(): void {
    for (const id of this.d.store.list()) {
      try {
        if (this.d.store.readState(id) || this.d.store.isCancelled(id)) continue;
        const request = this.d.store.readRequest(id);
        if (request?.ok) this.keepQueued(request.value, true);
      } catch (error) { this.d.log(`${id}: its place was not renewed, and will be tried again: ${(error as Error).message}`); }
    }
  }

  /**
   * The boxes a queued job that holds the turn may start on, now, and they are TAKEN in the ledger: or `wait` (a take lost to a race, or the boxes
   * cannot be had yet), or `fail` with the reason (nothing holds a box that would free one, so waiting would be for ever).
   */
  private async boxesFor(request: JobRequest, standing: Availability): Promise<Start | { wait: true } | { fail: string }> {
    const pool = await this.poolFor(request, standing);
    if (!("held" in pool)) return pool;
    const { held, unusable } = pool;
    const flexible = startsOnAny(request);
    const gone = flexible ? await this.notInInventory(request) : null;
    if (gone) return gone;
    const asking = flexible ? this.freeNamesOf(request, held) : request;
    const choice = await this.whileRenewing(() => this.chooseBoxes(asking, unusable));
    if (choice === null) return this.whenNoBoxChosen(request, true, "");
    this.passedOver.delete(request.id);
    if (shortOfPasses(request, choice)) return this.whenShortOfPasses(request, pool, choice);
    if ("refusal" in choice) return this.whenChoiceRefused(request, asking.boxes, pool, choice.refusal);
    // A count with a box for each pass waits for the held boxes it could use before it runs short.
    if (!flexible && shortOfReadyBoxes(request, choice.chosen) && this.usableBy(request.id, held).length) return this.whenNoBoxChosen(request, true, "");
    const { boxes, dropped, short } = choice.chosen;
    if (flexible && short) await this.passOver(request, [...unusable, ...[...boxes, ...dropped].map((b) => b.name)]);
    return this.takeChosen(request, choice.chosen);
  }

  /**
   * A job that must have its boxes together, short of one for each pass (A11-1166). It fails only when the boxes it could ever use are fewer than its
   * passes. Otherwise a `ready` job asks again for as many boxes as passes, which wakes sleeping ones, and a job still short stays queued and takes
   * nothing: with no time limit while a box it could use is held, reserved or on a trial.
   */
  private async whenShortOfPasses(request: JobRequest, pool: Pool, choice: Choose): Promise<Start | { wait: true } | { fail: string }> {
    let ever: string[];
    try { ever = await this.everUsable(request, choice); } catch (error) {
      this.d.log(`${request.id}: the fleet could not be read, so the job stays queued: ${(error as Error).message}`);
      return this.whenNoBoxChosen(request, true, "");
    }
    const never = passesRefusal(ever.length, request.passes);
    if (never) return { fail: never };
    const enough = wakesForPasses(request) ? await this.wokenForPasses(request, pool, ever) : null;
    if (enough) return this.takeChosen(request, enough);
    const reason = `${shortWords(choice, request.passes)}${pool.trialNotes}`;
    const comesBack = ever.some((box) => pool.held.includes(box) || box in pool.onTrial);
    return comesBack ? this.whenNoBoxChosen(request, true, reason) : this.waitAtMost(request, reason);
  }

  /** Every box this job could be given in time: the unparked ones, and for a trial job those that carry its release or were just chosen for it. */
  private async everUsable(request: JobRequest, choice: Choose): Promise<string[]> {
    const unparked = (await this.inventory()).filter((box) => !box.parked).map((box) => box.name);
    if (!request.trial) return unparked;
    const read = workerTrialsOf(this.d.trials());
    if ("unreadable" in read) throw new Error(read.unreadable);
    const carrying = read.records.filter((record) => record.code === request.trial!.code).map((record) => record.box);
    const chosen = "chosen" in choice ? [...choice.chosen.boxes, ...choice.chosen.dropped].map((box) => box.name) : [];
    return unparked.filter((name) => carrying.includes(name) || chosen.includes(name));
  }

  /**
   * One box for each pass, sleeping ones woken to make them up, or null when that many cannot be had. None is woken when the boxes of `ever` it may be
   * given now are too few for that to help.
   */
  private async wokenForPasses(request: JobRequest, pool: Pool, ever: string[]): Promise<Chosen | null> {
    const unusable = new Set(pool.unusable);
    for (const name of await this.sleepingOfTrial(request, pool, ever)) unusable.delete(name);
    if (ever.filter((name) => !unusable.has(name)).length < request.passes) return null;
    const counted: JobRequest = { ...request, boxes: { kind: "count", count: request.passes } };
    const choice = await this.whileRenewing(() => this.chooseBoxes(counted, unusable));
    if (choice === null || "refusal" in choice) return null;
    // A box that did not wake does not count: both passes of a page would share one of the others.
    return choice.chosen.boxes.length >= request.passes ? choice.chosen : null;
  }

  /**
   * A trial job's pool is judged by `/health`, which a sleeping box does not answer. These carry its release by record and are silent, so they may be
   * woken, and are judged once awake (`trialJudgement`).
   */
  private async sleepingOfTrial({ trial }: JobRequest, { held, unusable }: Pool, ever: string[]): Promise<string[]> {
    if (!trial) return [];
    const fields = this.d.driftFields();
    const names = ever.filter((name) => unusable.has(name) && !held.includes(name) && mayQualify(fields[name]));
    const { found } = await this.d.boxes.locate(names);
    const silent = await Promise.all(found.map(async (box) => (await this.read(box)) === null ? [box.name] : []));
    return silent.flat();
  }

  /** What a queued job may be chosen from, or why it is not chosen for at all: parked, on trial, drifting, or a record that cannot be read. */
  private async poolFor(request: JobRequest, standing: Availability): Promise<Pool | { wait: true } | { fail: string }> {
    // Before the drift read: a parked box may also carry an old difference, and "parked" is why it is refused (A11-825).
    const refused = await this.refusedAsParked(request);
    if (refused) return refused;
    const onTrial = this.onTrialFor(request);
    const drifting = this.driftFor(request);
    if (onTrial === null || drifting === null) return this.whenNoBoxChosen(request, true, "");
    const reserved = await this.reservedFrom(standing);
    if (reserved === null) return this.whenNoBoxChosen(request, true, "");
    const held = [...Object.keys(standing.excluded), ...reserved];
    // A trial job asked for by count or `ready` (A11-731) is chosen from the boxes that carry the release, so the others are left out of its pool, not failed.
    const notTrial = request.trial && request.boxes.kind !== "named" ? await this.leaveOutOfTrial(request, drifting, held) : [];
    if (notTrial === null) return this.whenNoBoxChosen(request, true, "");
    const unfit = namedUnfit(request, onTrial, drifting);
    if (unfit) return { fail: unfit };
    const trialNotes = Object.entries(onTrial).map(([box, why]) => `; ${box} is ${why}`).join("");
    return { held, unusable: new Set([...held, ...Object.keys(drifting), ...Object.keys(onTrial), ...notTrial]), onTrial, trialNotes };
  }

  /** No box could be chosen. A job that starts on any of its boxes leaves out the named ones that did not wake, or says which a count cannot use. */
  private async whenChoiceRefused(request: JobRequest, asked: JobRequest["boxes"], { held, unusable, trialNotes }: Pool, reason: string): Promise<{ wait: true } | { fail: string }> {
    const flexible = startsOnAny(request);
    if (flexible && request.boxes.kind === "named") return this.noneWoke(request, asked, held, reason);
    if (flexible) await this.passOver(request, [...unusable]);
    return this.whenNoBoxChosen(request, holdsItBack(request, held), `${reason}${trialNotes}`);
  }

  /** The boxes a job may not have because a job ahead of it may use any box but those in `only`. Null when the fleet cannot be read. */
  private async reservedFrom({ only }: Availability): Promise<string[] | null> {
    return only ? this.knownBut(only) : [];
  }

  /** Every box of the inventory but `names`, or null when the fleet cannot be read. */
  private async knownBut(names: string[]): Promise<string[] | null> {
    try { return (await this.d.boxes.known()).filter((name) => !names.includes(name)); } catch (error) {
      this.d.log(`the fleet could not be read: ${(error as Error).message}`);
      return null;
    }
  }

  /** A named box that has left the inventory fails the job, as it always did, and before the others are asked for without it. */
  private async notInInventory({ id, boxes }: JobRequest): Promise<{ wait: true } | { fail: string } | null> {
    if (boxes.kind !== "named") return null;
    try {
      const { missing } = await this.d.boxes.locate(boxes.names);
      return missing.length ? { fail: `not in the inventory: ${missing.join(", ")}` } : null;
    } catch (error) {
      this.d.log(`${id}: the fleet could not be read, so the job stays queued: ${(error as Error).message}`);
      return { wait: true };
    }
  }

  /** A job that named its boxes and starts on any of them, asking for the free ones only. */
  private freeNamesOf(request: JobRequest, held: string[]): JobRequest {
    if (request.boxes.kind !== "named") return request;
    const gone = this.unwoken.get(request.id);
    return { ...request, boxes: { kind: "named", names: request.boxes.names.filter((name) => !held.includes(name) && !gone?.has(name)) } };
  }

  /** None of the free boxes woke: they are left out of the job's later tries, and it fails only when no box is left to wait for. */
  private noneWoke(request: JobRequest, asked: JobRequest["boxes"], held: string[], reason: string): { wait: true } | { fail: string } {
    if (asked.kind !== "named" || request.boxes.kind !== "named") return { wait: true };
    const gone = this.unwoken.get(request.id) ?? new Map<string, string>();
    for (const name of asked.names) gone.set(name, reason);
    this.unwoken.set(request.id, gone);
    const left = request.boxes.names.filter((name) => !gone.has(name));
    if (!left.length || !left.some((name) => held.includes(name))) { this.unwoken.delete(request.id); return { fail: reason }; }
    this.d.claims.enqueue(request, this.queuedWaiting(request));
    this.d.log(`${request.id}: the job stays queued: ${reason}`);
    return { wait: true };
  }

  /** Note the boxes a count job's look could have had and did not get: every one but `except` and the parked ones, so a job behind it may use them. */
  private async passOver(request: JobRequest, except: string[]): Promise<void> {
    if (request.boxes.kind !== "count") return;
    let inventory: IdleFleet["boxes"];
    try { inventory = await this.inventory(); } catch (error) {
      this.d.log(`${request.id}: the fleet could not be read: ${(error as Error).message}`);
      return;
    }
    this.passedOver.set(request.id, new Set(inventory.filter((box) => !box.parked && !except.includes(box.name)).map((box) => box.name)));
    await this.refreshPlaces();
  }

  /** Of `boxes`, those the job's place does not say it cannot use. */
  private usableBy(id: string, boxes: string[]): string[] {
    const out = this.d.claims.waiting(id)?.cannotUse;
    return out ? boxes.filter((box) => !out.includes(box)) : boxes;
  }

  private async inventory(): Promise<IdleFleet["boxes"]> {
    return this.boxesRead ??= await this.d.boxes.inventory();
  }

  /**
   * KEEP EVERY WAITING PLACE RIGHT (A11-1114): each says which boxes its job cannot use, from one reading of the records, so it reserves no other job's
   * box and loses none when a box is put back. Records that cannot be read change nothing: they are not proof that a box is unusable.
   */
  private async refreshPlaces(): Promise<void> {
    let records: IdleFleet;
    try { records = idleFleetOf(await this.inventory(), this.d.drift(), this.d.trials()); } catch (error) {
      this.d.log(`what waiting jobs cannot use is not refreshed: ${(error as Error).message}`);
      return;
    }
    const { queued, leased } = this.d.claims.places();
    for (const entry of queued) {
      for (const box of leased) this.passedOver.get(entry.jobId)?.delete(box);
      this.refreshPlace(entry, records);
    }
  }

  /** One place, written only when it says something else than it should. A job that is cancelled or has ended is only waiting to be let go. */
  private refreshPlace({ jobId, want, partial, cannotUse: was }: Queued, records: IdleFleet): void {
    const request = this.d.store.readRequest(jobId);
    const state = this.d.store.readState(jobId);
    if (!request?.ok || this.d.store.isCancelled(jobId) || (state?.ok && isTerminal(state.value.state))) return;
    // A count job takes no box twice. A place for named boxes reserves those and no others.
    const had = state?.ok ? hadBoxes(state.value) : [];
    const out = "named" in want ? [] : [...new Set([...cannotUse(request.value, records), ...(this.passedOver.get(jobId) ?? []), ...had])];
    if (partial !== startsOnAny(request.value) || !sameBoxes(was, out)) this.d.claims.enqueue(request.value, { want, cannotUse: out });
  }

  /** The chosen boxes, judged and TAKEN in the ledger, the ones that did not wake included: a named waiter takes exactly what it named. */
  private async takeChosen(request: JobRequest, { boxes, dropped, notes }: Chosen): Promise<Start | { wait: true } | { fail: string }> {
    this.noBoxSince.delete(request.id);
    // The boxes `choose` woke are read now: a box that was asleep has no `/health` before it, and one that does not answer yet is waited for, not failed.
    const trialJudged = await this.trialJudgement(request, boxes);
    if (trialJudged) return trialJudged;
    // Counted before the drop: losing a box at the wake does not fail a job, as losing one mid-job does not. A box the job still waits for counts too.
    const wanted = wantedAfter(request, [...boxes, ...dropped].map((b) => b.name).concat([...(this.unwoken.get(request.id)?.keys() ?? [])])).count;
    const refusal = passesRefusal(boxes.length + dropped.length + wanted, request.passes);
    if (refusal) return { fail: refusal };
    const taken = isFactsJob(request) ? boxes : [...boxes, ...dropped];
    // A box put back while these woke may be one an older job now reserves.
    await this.refreshPlaces();
    // Read again with no await before the take: a deploy may have booked, run and let go while the boxes woke, and its records are all that says so.
    const onTrial = this.onTrialFor(request);
    if (onTrial === null || taken.some((box) => onTrial[box.name])) return { wait: true };
    if (!this.d.claims.take(request.id, taken.map((b) => b.name)).claimed) return { wait: true };
    if (boxes.length >= request.passes || wanted > 0) return { boxes, dropped, notes };
    return { boxes, dropped, notes: [...notes, `${boxes.length} ${boxes.length === 1 ? "box" : "boxes"} came up for ${request.passes} passes, so two passes of a page can share a box`] };
  }

  /**
   * What a job does when `choose` gave it no box (or too few). With a box held by another lease it waits, as it always did. With nothing held, a named job
   * and a trial job fail at once (their box, or their release on a box, does not come by waiting), while a `ready` or count job queues for `noBoxWaitMs` at
   * most, since a box on another ticket's trial, busy, warming or asleep comes back (A11-766).
   */
  private whenNoBoxChosen(request: JobRequest, somethingHeld: boolean, reason: string): { wait: true } | { fail: string } {
    const id = request.id;
    if (somethingHeld) { this.noBoxSince.delete(id); return { wait: true }; }
    if (request.boxes.kind === "named" || request.trial) return { fail: reason };
    return this.waitAtMost(request, reason);
  }

  /** The job stays queued, and fails with `reason` once it has waited `noBoxWaitMs` this way (A11-766). */
  private waitAtMost({ id }: JobRequest, reason: string): { wait: true } | { fail: string } {
    const since = this.noBoxSince.get(id) ?? this.d.now();
    this.noBoxSince.set(id, since);
    if (this.d.now() - since > this.d.noBoxWaitMs) { this.noBoxSince.delete(id); return { fail: `no box could be had for ${formatDuration(this.d.noBoxWaitMs)}: ${reason}` }; }
    this.d.log(`${id}: the job stays queued: ${reason}`);
    return { wait: true };
  }

  /**
   * The boxes a trial job of a count or `ready` may not use: every inventory box `trialBoxRefusal` does not accept. A box the trial accepts is also taken
   * out of `drifting`, since its worker code is the difference it came to try. A box in `held` cannot be had and is not read: another job may be
   * idling it (A11-1002). Null when the drift record or the inventory cannot be read: the job stays queued.
   */
  private async leaveOutOfTrial(request: JobRequest, drifting: Record<string, string>, held: string[]): Promise<string[] | null> {
    const { trial } = request;
    if (!trial) return [];
    let fields: Record<string, string[]>;
    let inventory: Box[];
    try {
      fields = this.d.driftFields();
      const names = (await this.d.boxes.known()).filter((name) => !held.includes(name));
      inventory = (await this.d.boxes.locate(names)).found;
    } catch (error) {
      this.d.log(`${request.id}: the trial job stays queued: ${(error as Error).message}`);
      return null;
    }
    const readings = await Promise.all(inventory.map(async (box) => [box, await this.read(box)] as const));
    const out: string[] = [];
    for (const [box, reading] of readings) {
      if (reading !== null && trialRefusalOf(box.name, fields, reading, trial) === null) delete drifting[box.name];
      else out.push(box.name);
    }
    return out;
  }

  /**
   * A trial job starts only on boxes that serve the trial release's own code and differ from the manifest in nothing else (`trialBoxRefusal`).
   * `fail` with every reason, `wait` when a box does not answer `/health` yet, or null for a job without a trial and one whose boxes all qualify.
   */
  private async trialJudgement(request: JobRequest, boxes: Box[]): Promise<{ wait: true } | { fail: string } | null> {
    const { trial } = request;
    if (!trial) return null;
    let fields: Record<string, string[]>;
    try { fields = this.d.driftFields(); } catch (error) {
      this.d.log(`${request.id}: the trial job stays queued: the drift record cannot be read: ${(error as Error).message}`);
      return { wait: true };
    }
    const readings = await Promise.all(boxes.map(async (box) => [box, await this.read(box)] as const));
    if (readings.some(([, reading]) => reading === null)) {
      this.d.log(`${request.id}: the trial job stays queued: ${readings.filter(([, reading]) => reading === null).map(([box]) => box.name).join(", ")} did not answer /health`);
      return { wait: true };
    }
    const why = readings.flatMap(([box, reading]) => trialRefusalOf(box.name, fields, reading, trial) ?? []);
    return why.length ? { fail: `${why.join("; ")}: a trial job runs only on boxes that carry its release` } : null;
  }

  /**
   * What the drift record says of each box, as a copy this job may edit, or null when it cannot be read (the job then stays queued). A facts job is not held
   * to the manifest: hardware does not depend on it. A trial job's boxes are judged against the trial's own code once they are awake (`trialJudgement`), so
   * what the manifest says of them is the difference it came to try.
   */
  private driftFor(request: JobRequest): Record<string, string> | null {
    if (isFactsJob(request)) return {};
    let drifting: Record<string, string>;
    try { drifting = { ...this.d.drift() }; } catch (error) {
      // A record that cannot be read is not proof that no box differs, so a job that has not started does not start on it.
      this.d.log(`${request.id}: the job stays queued: ${(error as Error).message}`);
      return null;
    }
    if (request.trial && request.boxes.kind === "named") for (const name of request.boxes.names) delete drifting[name];
    return drifting;
  }

  /**
   * The boxes a trial record keeps this job off, and why (A11-983): none for a trial job, which `trialBoxRefusal` judges, or a facts job, which reads hardware.
   * Null when the records cannot be read: that is not proof that no box is on trial.
   */
  private onTrialFor(request: JobRequest): Record<string, string> | null {
    if (isFactsJob(request) || request.trial) return {};
    const read = workerTrialsOf(this.d.trials());
    if ("unreadable" in read) {
      this.d.log(`${request.id}: the trial records cannot be read: ${read.unreadable}`);
      return null;
    }
    return Object.fromEntries(read.records.map((record) => [record.box, onTrialReason(record)]));
  }

  /**
   * `choose` wakes the boxes it names and drops one that does not come up; a facts job wakes each box as it reads it, so a box that does
   * not answer is its own entry. Null when the fleet cannot be read: the job stays queued.
   */
  private async chooseBoxes(request: JobRequest, excluded: ReadonlySet<string>): Promise<Choose | null> {
    try {
      return isFactsJob(request) && request.boxes.kind === "named" ? await this.locateNamed(request.boxes.names) : await this.d.boxes.choose(request.boxes, excluded, request.everyBox);
    } catch (error) {
      this.d.log(`${request.id}: the fleet could not be read, so the job stays queued: ${(error as Error).message}`);
      return null;
    }
  }

  /** What a capture job naming a parked box does: fail with why, or wait when the fleet cannot be read; null when it goes on. A facts job says it per box, as it reads each. */
  private async refusedAsParked(request: JobRequest): Promise<{ wait: true } | { fail: string } | null> {
    if (isFactsJob(request) || request.boxes.kind !== "named") return null;
    try {
      const parked = await this.d.boxes.parked(request.boxes.names);
      return parked.length ? { fail: parked.join("; ") } : null;
    } catch (error) {
      this.d.log(`${request.id}: the fleet could not be read, so the job stays queued: ${(error as Error).message}`);
      return this.whenNoBoxChosen(request, true, "");
    }
  }

  private async locateNamed(names: string[]): Promise<Choose> {
    const { found, missing } = await this.d.boxes.locate(names);
    if (missing.length) return { refusal: `not in the inventory: ${missing.join(", ")}` };
    return { chosen: { boxes: names.map((name) => found.find((box) => box.name === name)!), dropped: [], short: false, notes: [] } };
  }

  private async read(box: Box): Promise<BoxReading | null> {
    const health = await this.d.health(box).catch(() => null);
    return health ? { code: health.code ?? null, environment: health.environment ?? null, policy: health.policy ?? null } : null;
  }

  /** A job that never started ends here, with a state that says why: it is never dropped from the list. */
  private endUnstarted(request: JobRequest, state: "failed" | "cancelled", reason: string): void {
    this.noBoxSince.delete(request.id);
    this.unwoken.delete(request.id);
    this.passedOver.delete(request.id);
    const ended: JobStateFile = {
      version: request.version, state, reason, boxes: [], readings: {}, dropped: [], captures: [], notes: [],
      startedAt: null, finishedAt: this.iso(),
    };
    this.d.store.writeState(request.id, ended);
    this.d.store.writeManifest(request.id, buildManifest({ request, state: ended, pins: this.d.pins() }));
    this.letGo(request.id);
    this.d.log(`${request.id}: ${state}, ${reason}`);
  }

  /** A job the dead service was running: keep every record it wrote, take the captures it had sent again, and carry on. */
  private async resumeRunning(request: JobRequest, state: JobStateFile): Promise<void> {
    const id = request.id;
    const live = state.boxes.filter((name) => !state.dropped.some((d) => d.box === name));
    const { found, missing } = await this.d.boxes.locate(live);
    for (const box of missing) state.dropped.push({ box, reason: "no longer in the inventory when the service restarted" });
    const stillLive = found.map((b) => b.name);
    for (const entry of state.captures) {
      if (entry.status !== "dispatched") continue;
      entry.status = "pending";
      entry.note = RE_CAPTURED;
      delete entry.startedAt;
    }
    // Every dropped box, not only a missing one: a box dropped while its capture was in flight has that capture to hand on again.
    for (const { box } of state.dropped) if (state.captures.some((c) => c.box === box && c.status === "pending")) this.moveOff(request, state, box, stillLive);
    state.notes.push(`resumed after a service restart at ${this.iso()}`);
    // Only the boxes with pages left are taken again: a box the dead service had already let go of may be another job's by now, and is not this job's to resume.
    const released = new Set(stillLive.filter((name) => !this.hasWork(state, name)));
    const needed = stillLive.filter((name) => !released.has(name));
    // A job that goes on waiting must not keep the finished boxes the dead service still had leased.
    if (startsOnAny(request) && released.size) this.d.claims.releaseBoxes(id, [...released]);
    // Asked before `retake`, which takes a lapsed lease again and would hide that the boxes were free in between.
    const stillHeld = this.d.claims.holds(id);
    const claim = this.retakeAroundFollowers(request, state, needed, released);
    if (!claim.claimed) {
      this.failRun({ id, request, state, boxes: new Map(), streak: new Map(), refusals: new Map(), unproven: new Map(), released }, `could not resume: ${heldByWords(claim.heldBy)}`);
      this.letGo(id);
      return;
    }
    if (!stillHeld) this.restartIdle(id, state);
    this.d.store.writeState(id, state);
    this.launch({ id, request, state, boxes: new Map(found.map((b) => [b.name, b])), streak: new Map(), refusals: new Map(), unproven: new Map(), released });
  }

  /**
   * A restarted job takes the boxes it has work on. Such work may have just moved to a box the job had let go of, which a job following it now holds: that
   * page waits for the box, as it would in a service that had not restarted.
   */
  private retakeAroundFollowers(request: JobRequest, state: JobStateFile, needed: string[], released: Set<string>): ReturnType<BoxClaims["retake"]> {
    const take = (boxes: string[]): ReturnType<BoxClaims["retake"]> => boxes.length ? this.d.claims.retake(request, boxes) : { claimed: true };
    const claim = take(needed);
    if (claim.claimed || !Object.values(claim.heldBy).flat().every((holder) => this.follows(holder, request.id))) return claim;
    for (const box of Object.keys(claim.heldBy)) {
      takeBack(state.captures, box);
      released.add(box);
    }
    return take(needed.filter((box) => !(box in claim.heldBy)));
  }

  /** Whether `holder` is a job that follows job `source` with `--same-box-as`, directly or through another follower. */
  private follows(holder: string, source: string): boolean {
    const prefix = holderOf("");
    let id = holder.startsWith(prefix) ? holder.slice(prefix.length) : undefined;
    while (id !== undefined) {
      const request = this.d.store.readRequest(id);
      id = request?.ok ? request.value.sameBoxAs : undefined;
      if (id === source) return true;
    }
    return false;
  }

  /**
   * What a box gone from the inventory leaves behind. A page job's pages go to the boxes that are left. A case job's groups go only whole, and only when
   * untouched (`reassignGroups`); the rest of its cases fail with the reason.
   */
  private moveOff(request: JobRequest, state: JobStateFile, box: string, live: string[]): void {
    // A box's hardware is read on that box: its read is never moved to another.
    if (isFactsJob(request)) {
      for (const entry of state.captures.filter((c) => c.box === box && c.status === "pending")) this.failFactsUnsent(request.id, entry, leftTheFleet(box, "it is no longer in the inventory"));
      return;
    }
    if (request.sameBoxAs !== undefined) return takeBack(state.captures, box);
    if (!staysOnItsBox(request)) { reassign(state.captures, box, live, { noBoxApart: wantedBy(request, state).count ? "unplace" : "share" }); return; }
    if (request.eachBox) {
      const why = state.dropped.find((d) => d.box === box)!.reason;
      for (const entry of state.captures.filter((c) => c.box === box && c.status === "pending")) this.failUnsent(request.id, entry, leftTheFleet(box, why));
      return;
    }
    this.skipMatching(request.id, request, state, box);
    for (const { entry, error } of reassignGroups(state.captures, request.groups ?? {}, box, live).failed) this.failUnsent(request.id, entry, error);
  }

  /** Whether the job still has a page to send, or one in flight, on the box. */
  private hasWork(state: JobStateFile, name: string): boolean {
    return state.captures.some((c) => c.box === name && (c.status === "pending" || c.status === "dispatched"));
  }

  private launch(run: Run): void {
    this.d.log(`${run.id}: running on ${run.state.boxes.join(", ")}`);
    this.d.store.writeManifest(run.id, buildManifest({ request: run.request, state: run.state, pins: this.d.pins() }));
    this.running.set(run.id, run);
    // Its place for the boxes it did not get is there before any younger job is looked at.
    if (run.request.sameBoxAs !== undefined) {
      const wanted = this.followerWants(run);
      this.keepFollowerPlace(run, wanted);
      this.sayFollower(run, wanted, this.d.claims.availability(run.id));
    } else if (startsOnAny(run.request)) {
      this.keepPlace(run);
      this.say(run, this.d.claims.availability(run.id));
    }
    const finished = this.execute(run)
      .catch((error) => this.failRun(run, `internal error: ${(error as Error).stack ?? error}`))
      .finally(() => {
        // A job that ends lets go of its lease. A job the service stopped under is still running: its lease is renewed by the next start, and lapses at its grace if none comes.
        if (isTerminal(run.state.state)) this.letGo(run.id);
        this.runs.delete(run.id);
        this.running.delete(run.id);
      });
    this.runs.set(run.id, finished);
  }

  /** Every running job pushes its lease out, and says when it expects to end. A lease that is gone is said: the boxes may have been given to another job. */
  private renewRunning(): void {
    for (const run of this.running.values()) {
      try {
        this.retakeIfLapsed(run);
        // The end on the lease is of the captures its own boxes have.
        this.d.claims.renew(run.id, estimateFinish(run.state.captures.filter((c) => c.box !== UNPLACED), this.d.now()));
      } catch (error) { this.d.log(`${run.id}: the lease was not renewed, and will be tried again: ${(error as Error).message}`); }
    }
  }

  /**
   * A lease that has lapsed under a job still capturing (a tick blocked past the grace, or a ledger that could not be read) is taken again for the boxes
   * the job still needs, so the next job is not given a box with a capture on it. If another holder has the box by now, that is said: the worker's own
   * `429` is then the only thing between two captures, and it is not this job's to hide.
   * A job still idling takes nothing on such boxes: the idle starts again when they are taken back, and `idleFirst` fails the job when they cannot be.
   */
  private retakeIfLapsed(run: Run): Holding {
    const needed = run.state.boxes.filter((name) => !run.released.has(name) && this.hasWork(run.state, name));
    if (!needed.length || this.d.claims.holds(run.id)) return null;
    const claim = this.d.claims.retake(run.request, needed);
    this.d.log(claim.claimed ? `${run.id}: its lease had lapsed and was taken again` : `${run.id}: its lease lapsed and ${heldByWords(claim.heldBy, "is now held by")}`);
    if (!claim.claimed) return claim.heldBy;
    if (this.restartIdle(run.id, run.state)) this.persist(run);
    return null;
  }

  /** A lease that lapsed before any capture was sent leaves no proof that the boxes were idle, so the idle starts again from now. True when it did. */
  private restartIdle(id: string, state: JobStateFile): boolean {
    if (!state.idle || captureSent(state.captures)) return false;
    state.idle = idleFrom(state.idle.minutes, this.d.now());
    state.notes.push(`the lease lapsed before a capture was sent, so the idle started again at ${state.idle.from}`);
    this.d.log(`${id}: idle started again, until ${state.idle.until}`);
    return true;
  }

  /**
   * The idle before a job's first capture: nothing is sent to its boxes, `/health` included. A box with no capture to do is let go before it. Returns who
   * holds the boxes when they were lost to another job.
   */
  private async idleFirst(run: Run): Promise<Record<string, string[]> | null> {
    const toCapture = (): boolean => this.liveBoxes(run).some((name) => this.hasWork(run.state, name));
    if (!run.state.idle || !toCapture()) return null;
    // What needs no capture is skipped now, so a box with nothing else is let go and not idled.
    for (const name of this.liveBoxes(run)) if (this.skipMatching(run.id, run.request, run.state, name)) this.persist(run);
    this.releaseFinished(run, new Map());
    if (!toCapture()) return null;
    return waitOutIdle({
      window: () => run.state.idle!,
      // A ledger that is busy is not a lost lease and not a held one: the idle does not end until it can be told.
      holding: () => {
        try { return this.retakeIfLapsed(run); } catch (error) {
          this.d.log(`${run.id}: the lease could not be read, and will be tried again: ${(error as Error).message}`);
          return {};
        }
      },
      now: this.d.now, sleep: this.d.sleep, pollMs: this.d.busyPollMs,
      stopped: () => this.stopping || this.d.store.isCancelled(run.id),
    });
  }

  /**
   * Let go of a finished job's lease. A ledger that is busy or unreadable at this moment must not fail a job that has already ended, nor leave the
   * service with a rejection nobody handles: the lease then lapses at its grace, which is what a lease is for.
   */
  private letGo(id: string): void {
    try { this.d.claims.release(id); } catch (error) { this.d.log(`${id}: its lease was not released and will lapse at its grace: ${(error as Error).message}`); }
  }

  private persist(run: Run): void { this.d.store.writeState(run.id, run.state); }

  private liveBoxes(run: Run): string[] {
    return run.state.boxes.filter((name) => run.boxes.has(name) && !run.state.dropped.some((d) => d.box === name));
  }

  private async execute(run: Run): Promise<void> {
    // Only a job with an idle waits here: one without dispatches as soon as it is launched.
    const lost = run.state.idle ? await this.idleFirst(run) : null;
    if (lost) return this.failRun(run, `could not resume: ${heldByWords(lost)}`);
    // Each wait has its own: the tick ends it, so a job with nothing in flight sees a box join, a cancel and a stop.
    const changed = (): Promise<void> => new Promise((resolve) => { run.wake = resolve; });
    const inflight = new Map<string, Promise<void>>();
    try {
      while (!this.stopping && !this.d.store.isCancelled(run.id)) {
        // Before the release, so that a box with more of the other job's pages to take is not let go and asked for again.
        this.placeSameBox(run);
        this.releaseFinished(run, inflight);
        this.placeUnplaced(run);
        // A finished box is let go first, so a drift record cannot take it out of a job it has no more work in; a box that leaves now is let go at once.
        this.dropOnTrial(run);
        this.dropDrifting(run);
        this.releaseFinished(run, inflight);
        this.dispatchIdleBoxes(run, inflight);
        // A box whose last groups were just skipped has no work left: it is let go now, not when another box's capture ends.
        this.releaseFinished(run, inflight);
        if (!inflight.size && !this.waitsForBox(run)) break;
        await Promise.race([...inflight.values(), changed()]);
      }
    } finally {
      // Whatever ended the loop, no capture is left running unrecorded behind a job that has let go of its boxes.
      await Promise.allSettled(inflight.values());
    }
    this.conclude(run);
  }

  /** How many boxes the job asked for and has not yet had or given up on. */
  private boxesToCome(run: Run): number {
    return wantedBy(run.request, run.state).count;
  }

  /** Whether captures wait for a box: one that is still to come, or one of the job's own that another job holds for now. */
  private waitsForBox(run: Run): boolean {
    if (run.request.sameBoxAs !== undefined) return unplaced(run.state.captures).length > 0 && !this.sameBoxOf(run).stranded;
    return unplaced(run.state.captures).length > 0 && (this.boxesToCome(run) > 0 || this.liveBoxes(run).length > 0);
  }

  /** No other box is to come, so what was held back goes to the boxes there are, and two passes of a page can share one. */
  private placeUnplaced(run: Run): void {
    if (run.request.sameBoxAs !== undefined || !unplaced(run.state.captures).length || this.boxesToCome(run)) return;
    const { live } = this.handOnTo(run, UNPLACED);
    if (!live.length) return;
    const moved = reassign(run.state.captures, UNPLACED, live);
    const shared = moved.filter((m) => run.state.captures.some((c) => c !== m && c.page === m.page && c.box === m.box));
    if (shared.length) run.state.notes.push(`no other box can come, so two passes of ${shared.length} ${shared.length === 1 ? "page" : "pages"} share a box`);
    this.persist(run);
  }

  private sameBoxOf(run: Run): SameBox {
    return sameBox(sourceOf(this.d.store, run.request.sameBoxAs!), run.state);
  }

  /** The boxes a running job holds now: its live ones that it has not let go of. */
  private heldNow(run: Run): string[] {
    return this.liveBoxes(run).filter((box) => !run.released.has(box));
  }

  /** Put on the boxes a follower holds what may go to them now. Nothing for another job. */
  private placeSameBox(run: Run): void {
    if (run.request.sameBoxAs === undefined) return;
    const held = this.heldNow(run);
    const ready = this.sameBoxOf(run).ready.filter((p) => held.includes(p.box));
    if (!ready.length) return;
    putOn(run.state, ready);
    this.persist(run);
  }

  /** The boxes a running follower still has to take. */
  private followerWants(run: Run): string[] {
    const held = this.heldNow(run);
    return this.sameBoxOf(run).wanted.filter((box) => !held.includes(box));
  }

  /** A follower's place names the boxes it has still to take; it has none while there is no such box. */
  private keepFollowerPlace(run: Run, wanted: string[]): void {
    if (wanted.length) this.nameInPlace(run.request, wanted);
    else if (this.d.claims.waiting(run.id)) this.d.claims.unqueue(run.id);
  }

  private sayFollower(run: Run, wanted: string[], standing: Availability | null): void {
    const heldBy = [...new Set(wanted.flatMap((box) => standing?.excluded[box] ?? []))];
    this.sayAwaiting(run, wanted.length ? { count: wanted.length, boxes: wanted, heldBy } : undefined);
  }

  /** A running follower takes the boxes the other job is done with: woken and checked, then TAKEN, then given their captures. */
  private async joinFollower(run: Run): Promise<void> {
    this.placeSameBox(run);
    let wanted = this.followerWants(run);
    this.keepFollowerPlace(run, wanted);
    if (!wanted.length) return this.sayFollower(run, wanted, null);
    await this.refreshPlaces();
    if (!this.stillGoing(run)) return;
    const standing = this.d.claims.availability(run.id);
    this.sayFollower(run, wanted, standing);
    const held = await this.heldFrom(standing);
    if (held === null) return void this.noBoxSince.delete(run.id);
    const candidates = [...new Set(this.sameBoxOf(run).ready.map((p) => p.box))].filter((box) => wanted.includes(box) && !held.includes(box));
    if (!candidates.length || this.notYet(run.id)) return;
    this.later(run.id);
    const found = await this.followerJoiners(run.request, candidates, held);
    if (found === null) return;
    await this.refreshPlaces();
    if (!this.stillGoing(run)) return;
    this.admitFollower(run, found);
    wanted = this.followerWants(run);
    this.keepFollowerPlace(run, wanted);
    this.sayFollower(run, wanted, standing);
    if (!found.boxes.length && !found.dropped.length) this.followerFoundNone(run, candidates);
  }

  private admitFollower(run: Run, { boxes, dropped, readings }: ReadJoiners): void {
    for (const { box, reason } of dropped) this.dropFromFollower(run, box, reason);
    const onTrial = this.onTrialFor(run.request);
    if (onTrial === null) return;
    const ready = new Set(this.sameBoxOf(run).ready.map((p) => p.box));
    const taking = boxes.filter((box) => !onTrial[box.name] && ready.has(box.name));
    if (!taking.length || !this.d.claims.take(run.id, taking.map((b) => b.name)).claimed) return;
    this.noBoxSince.delete(run.id);
    this.retryAt.delete(run.id);
    const at = this.iso();
    for (const box of taking) {
      run.boxes.set(box.name, box);
      run.released.delete(box.name);
      // A box the other job took back and gave a late page is taken a second time.
      if (!run.state.boxes.includes(box.name)) {
        run.state.boxes.push(box.name);
        run.state.joinedAt = { ...run.state.joinedAt, [box.name]: at };
      }
      run.state.readings[box.name] = readings[box.name] ?? null;
      this.d.log(`${run.id}: ${box.name} joined`);
    }
    this.placeSameBox(run);
    this.persist(run);
    this.d.store.writeManifest(run.id, buildManifest({ request: run.request, state: run.state, pins: this.d.pins() }));
  }

  private dropFromFollower(run: Run, box: string, reason: string): void {
    run.state.dropped.push({ box, reason });
    takeBack(run.state.captures, box);
    this.persist(run);
    this.d.log(`${run.id}: ${box} dropped: ${reason}`);
  }

  /**
   * While the other job runs, a follower waits however long it takes, since its boxes are certain to come free. Once that job has ended, boxes that nothing
   * holds and that still cannot be had for `noBoxWaitMs` are given up on, and their pages move.
   */
  private followerFoundNone(run: Run, candidates: string[]): void {
    const idle = !run.state.captures.some((c) => c.status === "dispatched");
    if (!idle || !sourceOf(this.d.store, run.request.sameBoxAs!).ended) return void this.noBoxSince.delete(run.id);
    const since = this.noBoxSince.get(run.id) ?? this.d.now();
    this.noBoxSince.set(run.id, since);
    if (this.d.now() - since <= this.d.noBoxWaitMs) return;
    this.noBoxSince.delete(run.id);
    for (const box of candidates) this.dropFromFollower(run, box, `it could not be had for ${formatDuration(this.d.noBoxWaitMs)}`);
  }

  /** How many boxes a running job could use now, and which it waits for. */
  private joinable(run: Run): { wanted: Wanted; room: number } {
    const wanted = wantedBy(run.request, run.state);
    return { wanted, room: wanted.count ? Math.min(wanted.count, roomFor(run.state.captures, this.liveBoxes(run))) : 0 };
  }

  /** The job's place in the queue says what it wants now: it has none once it could give a new box nothing. */
  private keepPlace(run: Run): void {
    const { claims } = this.d;
    const { wanted, room } = this.joinable(run);
    const entry = claims.waiting(run.id);
    if (!room) {
      if (entry) claims.unqueue(run.id);
      return;
    }
    const want = run.request.boxes.kind === "named" ? { named: wanted.names } : { count: room };
    // A count job takes no box twice, so one it has had, and may have let go, is not held against the jobs behind it.
    const had = run.request.boxes.kind === "count" ? [...hadBoxes(run.state)] : [];
    const cannotUse = [...new Set([...(entry?.cannotUse ?? []), ...had])];
    if (JSON.stringify(entry?.want) !== JSON.stringify(want) || cannotUse.length !== (entry?.cannotUse?.length ?? 0)) claims.enqueue(run.request, { want, cannotUse });
  }

  /** `awaiting` in the state: what the job waits for and who holds it, or nothing. Written only when it changes. */
  private say(run: Run, standing: Availability | null): void {
    const { wanted, room } = this.joinable(run);
    const holders = (names: string[]): string[] => [...new Set(names.flatMap((name) => standing?.excluded[name] ?? []))];
    const usable = (): string[] => this.usableBy(run.id, Object.keys(standing?.excluded ?? {}));
    const awaiting: Awaiting | undefined = room
      ? { count: wanted.count, boxes: wanted.names, heldBy: holders(wanted.names.length ? wanted.names : usable()) }
      : undefined;
    this.sayAwaiting(run, awaiting);
  }

  private sayAwaiting(run: Run, awaiting: Awaiting | undefined): void {
    if (JSON.stringify(run.state.awaiting) === JSON.stringify(awaiting)) return;
    run.state.awaiting = awaiting;
    this.persist(run);
  }

  private stillGoing(run: Run): boolean {
    return this.running.get(run.id) === run && !this.stopping && !isTerminal(run.state.state) && !this.d.store.isCancelled(run.id);
  }

  /** A running job that still waits for boxes takes the ones it can have now: woken and checked, then TAKEN, then given its share of the unsent pages. */
  private async join(run: Run | undefined): Promise<void> {
    if (!run || !startsOnAny(run.request) || !this.stillGoing(run)) return;
    if (run.request.sameBoxAs !== undefined) return this.joinFollower(run);
    this.keepPlace(run);
    if (!this.joinable(run).room) return this.say(run, null);
    await this.refreshPlaces();
    if (!this.stillGoing(run)) return;
    const standing = this.d.claims.availability(run.id);
    this.say(run, standing);
    if (!standing.grantable) { this.noBoxSince.delete(run.id); return; }
    if ((this.retryAt.get(run.id) ?? 0) > this.d.now()) return;
    const reserved = await this.reservedFrom(standing);
    if (reserved === null) return;
    const held = [...Object.keys(standing.excluded), ...reserved];
    const found = await this.joinersFor(run, held);
    if (found === null) return;
    // Waking them takes minutes, in which a box may have been put back that an older job now reserves.
    await this.refreshPlaces();
    if (!this.stillGoing(run)) return;
    this.admit(run, found);
    this.keepPlace(run);
    this.say(run, standing);
    if (!found.boxes.length && !found.dropped.length) this.foundNone(run, held);
  }

  /** The boxes that could join now, woken and judged, and the ones the job gives up on. Nothing is taken and the state is not changed. */
  private async joinersFor(run: Run, held: string[]): Promise<ReadJoiners | null> {
    const { request } = run;
    const drifting = this.driftFor(request);
    const onTrial = this.onTrialFor(request);
    if (drifting === null || onTrial === null) return null;
    const unfit = { ...drifting, ...onTrial };
    const found = request.boxes.kind === "named" ? await this.namedWaitedFor(run, held, unfit) : await this.countedJoiners(run, held, drifting, unfit);
    return found && this.readJoiners(request, found);
  }

  private async readJoiners(request: JobRequest, found: Joiners): Promise<ReadJoiners | null> {
    const judged = await this.judgeJoiners(request, found);
    if (!judged) return null;
    return { ...judged, readings: Object.fromEntries(await Promise.all(judged.boxes.map(async (box) => [box.name, await this.read(box)] as const))) };
  }

  private namedWaitedFor(run: Run, held: string[], unfit: Record<string, string>): Promise<Joiners | null> {
    const { wanted, room } = this.joinable(run);
    return this.namedJoiners(run.request, wanted.names.filter((name) => !held.includes(name)), held, { unfit, room });
  }

  /** Of the boxes `free`, which nothing holds, up to `room` that woke, and the ones the job gives up on. */
  private async namedJoiners(request: JobRequest, free: string[], held: string[], { unfit, room = free.length }: { unfit: Record<string, string>; room?: number }): Promise<Joiners | null> {
    const dropped: Joiners["dropped"] = [];
    let candidates: string[];
    try {
      const { missing } = await this.d.boxes.locate(free);
      for (const name of free) {
        const [parked] = await this.d.boxes.parked([name]);
        const reason = missing.includes(name) ? "no longer in the inventory" : parked ?? unfit[name];
        if (reason) dropped.push({ box: name, reason });
      }
      candidates = free.filter((name) => !dropped.some((d) => d.box === name)).slice(0, room);
    } catch (error) {
      this.d.log(`${request.id}: the fleet could not be read, so no box joins: ${(error as Error).message}`);
      return null;
    }
    if (!candidates.length) return { boxes: [], dropped };
    const choice = await this.whileRenewing(() => this.chooseBoxes({ ...request, boxes: { kind: "named", names: candidates } }, new Set(held)));
    if (choice === null) return { boxes: [], dropped };
    if ("refusal" in choice) return { boxes: [], dropped: [...dropped, ...candidates.map((box) => ({ box, reason: choice.refusal }))] };
    return { boxes: choice.chosen.boxes, dropped: [...dropped, ...choice.chosen.dropped.map((b) => ({ box: b.name, reason: b.reason }))] };
  }

  private async countedJoiners(run: Run, held: string[], drifting: Record<string, string>, unfit: Record<string, string>): Promise<Joiners | null> {
    const { request, state } = run;
    const had = [...hadBoxes(state)];
    const notTrial = request.trial ? await this.leaveOutOfTrial(request, drifting, [...held, ...had]) : [];
    if (notTrial === null) return null;
    // `leaveOutOfTrial` takes a trial box out of `drifting`: its difference is the one it came to try.
    const excluded = new Set([...held, ...had, ...Object.keys(unfit).filter((box) => !request.trial || drifting[box]), ...notTrial]);
    const asked: JobRequest = { ...request, boxes: { kind: "count", count: this.joinable(run).room } };
    const choice = await this.whileRenewing(() => this.chooseBoxes(asked, excluded));
    if (choice === null) return null;
    this.later(run.id);
    const chosen = "refusal" in choice ? [] : [...choice.chosen.boxes, ...choice.chosen.dropped].map((b) => b.name);
    this.passedOver.delete(run.id);
    if ("refusal" in choice || choice.chosen.short) await this.passOver(request, [...excluded, ...chosen]);
    if ("refusal" in choice) {
      this.d.log(`${run.id}: no box joins: ${choice.refusal}`);
      return { boxes: [], dropped: [] };
    }
    return { boxes: choice.chosen.boxes, dropped: choice.chosen.dropped.map((b) => ({ box: b.name, reason: b.reason })) };
  }

  /** A trial job's joiners must carry its release; one that does not answer `/health` yet joins later. */
  private async judgeJoiners(request: JobRequest, found: Joiners): Promise<Joiners | null> {
    const { trial } = request;
    if (!trial || !found.boxes.length) return found;
    let fields: Record<string, string[]>;
    try { fields = this.d.driftFields(); } catch (error) {
      this.d.log(`${request.id}: no box joins: the drift record cannot be read: ${(error as Error).message}`);
      return null;
    }
    const readings = await Promise.all(found.boxes.map(async (box) => [box, await this.read(box)] as const));
    const judged = readings.flatMap(([box, reading]) => reading === null ? [] : [{ box, why: trialRefusalOf(box.name, fields, reading, trial) }]);
    return { boxes: judged.filter((j) => j.why === null).map((j) => j.box), dropped: [...found.dropped, ...judged.flatMap((j) => j.why === null ? [] : [{ box: j.box.name, reason: j.why }])] };
  }

  /**
   * Give up on the unfit ones, TAKE the rest and share the unsent pages with them. The boxes are read before the take, and nothing is awaited between
   * the check that the job still has pages to send, the take and the state that says so.
   */
  private admit(run: Run, { boxes, dropped, readings }: ReadJoiners): void {
    for (const { box, reason } of dropped) {
      run.state.dropped.push({ box, reason });
      this.d.log(`${run.id}: ${box} dropped: ${reason}`);
    }
    if (dropped.length) this.persist(run);
    const { room } = this.joinable(run);
    const onTrial = this.onTrialFor(run.request);
    if (onTrial === null) return;
    const taking = boxes.filter((box) => !onTrial[box.name]).slice(0, room);
    if (!taking.length || !this.d.claims.take(run.id, taking.map((b) => b.name)).claimed) return;
    this.noBoxSince.delete(run.id);
    const at = this.iso();
    for (const box of taking) {
      run.boxes.set(box.name, box);
      run.released.delete(box.name);
      run.state.boxes.push(box.name);
      run.state.joinedAt = { ...run.state.joinedAt, [box.name]: at };
      run.state.readings[box.name] = readings[box.name] ?? null;
      shareWith(run.state.captures, box.name, this.liveBoxes(run));
      this.d.log(`${run.id}: ${box.name} joined`);
    }
    this.persist(run);
    this.d.store.writeManifest(run.id, buildManifest({ request: run.request, state: run.state, pins: this.d.pins() }));
  }

  /** No box could be had although nothing holds one: a job with nothing in flight gives up waiting after `noBoxWaitMs`, as a queued job does. */
  private foundNone(run: Run, held: string[]): void {
    const idle = !run.state.captures.some((c) => c.status === "dispatched") && unplaced(run.state.captures).length > 0;
    const had = hadBoxes(run.state);
    if (held.some((box) => !had.has(box)) || !idle) { this.noBoxSince.delete(run.id); return; }
    const since = this.noBoxSince.get(run.id) ?? this.d.now();
    this.noBoxSince.set(run.id, since);
    if (this.d.now() - since <= this.d.noBoxWaitMs) return;
    this.noBoxSince.delete(run.id);
    run.state.stoppedWaiting = true;
    run.state.notes.push(`no other box could be had for ${formatDuration(this.d.noBoxWaitMs)}, so the job stopped waiting`);
    this.persist(run);
  }

  /**
   * A box with a trial record leaves a job without `--trial` (A11-983): a box the job had let go of, or whose lease lapsed, may have been deployed to since.
   * Records that cannot be read take no box off a running job, as a drift record that cannot be read takes none.
   */
  private dropOnTrial(run: Run): void {
    const onTrial = this.onTrialFor(run.request) ?? {};
    for (const name of this.liveBoxes(run)) {
      if (onTrial[name] && !run.released.has(name)) this.leave(run, name, onTrial[name]!);
    }
  }

  /** A box the drift record names leaves the job; its capture in flight, if any, ends and is kept. */
  private dropDrifting(run: Run): void {
    if (isFactsJob(run.request)) return;
    let drifting: Record<string, string>;
    try { drifting = this.d.drift(); } catch (error) {
      // Nothing is known, so nothing is dropped: a box leaves a running job on a difference that was read, never on one guessed.
      this.d.log(`${run.id}: no box is dropped on a drift record that cannot be read: ${(error as Error).message}`);
      return;
    }
    const fields = run.request.trial ? this.driftFieldsOrNull(run) : null;
    for (const name of this.liveBoxes(run)) {
      if (!drifting[name] || run.released.has(name)) continue;
      // A trial box keeps its job while the worker code is its only difference and it still serves the trial's code (the reading is the job's start).
      const { trial } = run.request;
      if (trial && fields && trialRefusalOf(name, fields, run.state.readings[name], trial) === null) continue;
      this.leave(run, name, drifting[name]!);
    }
  }

  /** The fields the drift record gives each box, or null when it cannot be read: then no trial box is kept on a guess. */
  private driftFieldsOrNull(run: Run): Record<string, string[]> | null {
    try { return this.d.driftFields(); } catch (error) {
      this.d.log(`${run.id}: no trial box is kept on a drift record that cannot be read: ${(error as Error).message}`);
      return null;
    }
  }

  /** A box with no capture left to send or to wait for is let go at once, so the next job in the queue can start on it. */
  private releaseFinished(run: Run, inflight: Map<string, Promise<void>>): void {
    const finished = run.state.boxes.filter((name) => !run.released.has(name) && !inflight.has(name) && !this.hasWork(run.state, name));
    if (!finished.length) return;
    try { this.d.claims.releaseBoxes(run.id, finished); } catch (error) {
      // Not marked as released, so the next pass asks again; a job does not fail because the ledger was busy for a moment.
      this.d.log(`${run.id}: boxes not released yet, will try again: ${(error as Error).message}`);
      return;
    }
    for (const name of finished) run.released.add(name);
  }

  /** Send each live box that is idle its next pending capture, marking it `dispatched` in `state.json` BEFORE it is sent. */
  private dispatchIdleBoxes(run: Run, inflight: Map<string, Promise<void>>): void {
    for (const name of this.liveBoxes(run)) {
      if (inflight.has(name)) continue;
      const next = this.nextCapture(run, name);
      if (!next) continue;
      next.status = "dispatched";
      next.startedAt = this.iso();
      this.persist(run);
      inflight.set(name, this.captureOne(run, name, next).finally(() => inflight.delete(name)));
    }
  }

  /**
   * The box's next pending capture. A group that has not begun and whose `skipWhen` matches the box's environment is skipped whole, first: no capture is
   * sent and no record is written, so what the box already holds stands.
   */
  private nextCapture(run: Run, name: string): CaptureEntry | undefined {
    if (this.skipMatching(run.id, run.request, run.state, name)) this.persist(run);
    return run.state.captures.find((c) => c.box === name && c.status === "pending");
  }

  /** Skip the groups of a case job that its box's environment says need no capture. True when any were. */
  private skipMatching(id: string, request: JobRequest, state: JobStateFile, name: string): boolean {
    if (!request.cases) return false;
    const skipped = skipMatchingGroups(state.captures, request.groups ?? {}, name, state.readings[name]);
    for (const group of new Set(skipped.map((c) => c.group))) this.d.log(`${id}: group ${group} skipped on ${name}: ${SKIPPED}`);
    return skipped.length > 0;
  }

  /** The body sent for an entry: a case's own body exactly, else the job's body, with the URL. Nothing else is merged in. */
  private bodyFor(run: Run, entry: CaptureEntry): Record<string, unknown> {
    const own = entry.case === undefined ? undefined : run.request.cases?.find((c) => c.id === entry.case);
    return { ...(own ? own.body : run.request.body), url: entry.page };
  }

  private async captureOne(run: Run, name: string, entry: CaptureEntry): Promise<void> {
    if (isFactsJob(run.request)) return this.readOne(run, name, entry);
    const box = run.boxes.get(name)!;
    if (entry.note === RE_CAPTURED) {
      const idle = await this.waitIdle(box, run.id);
      // A stop ends that wait, and a stopping service sends nothing: the next one takes this capture again.
      if (this.stopping) return;
      if (!idle) entry.note = `${RE_CAPTURED}; the box still reported busy after ${Math.round(this.d.busyWaitMs / 1000)}s, so the capture was sent anyway`;
    }
    const { status, capture, rejection } = await this.send(box, this.bodyFor(run, entry));
    const outcome = outcomeOf(status, rejection, capture);
    if (outcome === "refused" || outcome === "timed-out" || (outcome === "foreign-window" && !handedOnForWindow(entry))) {
      return this.bounce(run, name, entry, { outcome, reason: errorOf(capture, status) });
    }
    const record: CaptureRecord = { capturedAt: this.iso(), worker: name, status, capture, ...(entry.note ? { note: entry.note } : {}) };
    this.d.store.writeRecord(run.id, entry.file, record);
    entry.finishedAt = record.capturedAt;
    entry.httpStatus = status;
    Object.assign(entry, stampOf(capture));
    entry.status = status >= 200 && status < 300 ? "done" : "failed";
    if (entry.status === "failed") entry.error = errorOf(capture, status);
    this.settleBox(run, name, outcome, entry);
    this.persist(run);
    // A page's second window counts too: a box that keeps showing one must leave a case job, where the page never moves.
    if (outcome === "foreign-window") await this.countSecondWindow(run, name, entry);
  }

  /** One capture sent to one box: its answer, or the rejection when it had none. */
  private async send(box: Box, body: Record<string, unknown>): Promise<{ status: number; capture: unknown; rejection?: Error }> {
    try {
      const result = await this.d.capture(box, body);
      return { status: result.status, capture: result.json ?? { error: (result.text ?? "").slice(0, 300) } };
    } catch (error) {
      const rejection = error as Error;
      // A connection that fails is a record too, and it names the worker, never its address.
      return { status: 0, capture: { error: `${box.name}: ${String(rejection.message).replaceAll(new URL(box.url).hostname, box.name)}` }, rejection };
    }
  }

  private async countSecondWindow(run: Run, name: string, entry: CaptureEntry): Promise<void> {
    const row = this.addRefusal(run, name, { why: `${WHY["foreign-window"]}: ${entry.error}`, windowOn: entry.page });
    if (this.mustLeaveRefusing(run, name, row)) await this.leaveRefusing(run, name, row);
  }

  /** A box counts one page's window once in a row: the same page showing it again may be the page's own, so two passes of it do not empty the fleet. */
  private addRefusal(run: Run, name: string, refusal: Refusal): Refusal[] {
    const before = run.refusals.get(name) ?? [];
    const counted = refusal.windowOn !== undefined && before.some((r) => r.windowOn === refusal.windowOn);
    const row = counted ? before : [...before, refusal];
    run.refusals.set(name, row);
    return row;
  }

  private mustLeaveRefusing(run: Run, name: string, row: Refusal[]): boolean {
    return row.length >= REFUSED_LIMIT && !run.state.dropped.some((d) => d.box === name);
  }

  /**
   * A refusal, a timeout before the deadline, or a capture's first foreign window is not a capture: no record is written and the page goes back to
   * `pending`, with the bounce kept on the entry. A page job hands it to another live box; a case job keeps it where it is, because a group is never split. A timeout first waits for the box to
   * report idle, so the capture it may still be running is not answered with a second request.
   */
  private async bounce(run: Run, name: string, entry: CaptureEntry, { outcome, reason }: Bounce): Promise<void> {
    const why = `${WHY[outcome]}: ${reason}`;
    entry.status = "pending";
    delete entry.startedAt;
    delete entry.httpStatus;
    delete entry.error;
    // The restart note belongs to the box the page was re-captured on: it is not carried to another.
    if (entry.note?.startsWith(RE_CAPTURED)) delete entry.note;
    const fault = outcome === "foreign-window" ? { fault: HANDED_ON_FAULT.FOREIGN_WINDOW } : {};
    entry.bounces = [...(entry.bounces ?? []), { box: name, at: this.iso(), reason: why, ...fault }];
    const row = this.addRefusal(run, name, { why, ...(outcome === "foreign-window" ? { windowOn: entry.page } : {}) });
    // A busy or slow box is not a faulty one. A foreign window says nothing either way about its run of faults.
    if (outcome !== "foreign-window") run.streak.set(name, 0);
    const dropped = run.state.dropped.find((d) => d.box === name);
    const leaving = this.mustLeaveRefusing(run, name, row);
    if (dropped) this.rehome(run, name, entry, dropped.reason);
    // A window's page moves at once, even off a box about to leave: a restart before it has left must not send the page back for its one other try.
    else if ((!leaving || outcome === "foreign-window") && !staysOnItsBox(run.request)) {
      // While another box is to come, a refused or slow page stays rather than share one; a window's page never stays, and waits for that box.
      const whileWaiting = outcome === "foreign-window" ? "unplace" : "stay";
      reassign(run.state.captures, name, this.handOnTo(run, name).live, { only: entry, noBoxApart: this.boxesToCome(run) ? whileWaiting : "share" });
    }
    this.persist(run);
    // Before the box is sent anything again, it reports idle: the capture it refused for, or timed out on, may still be running there.
    if (!(await this.waitIdle(run.boxes.get(name)!, run.id))) this.d.log(`${run.id}: ${name} still reported busy after it: ${why}`);
    if (leaving) await this.leaveRefusing(run, name, row);
  }

  /** A page bounced back by a box that has already left the job: nothing dispatches to that box any more, so the page moves on or is failed, never left pending. */
  private rehome(run: Run, name: string, entry: CaptureEntry, why: string): void {
    if (run.request.sameBoxAs !== undefined) return takeBack(run.state.captures, name);
    const { live, followerHasBoxes } = this.handOnTo(run, name);
    const waiting = this.boxesToCome(run) > 0 || followerHasBoxes;
    if ((live.length || waiting) && !staysOnItsBox(run.request)) reassign(run.state.captures, name, live, { only: entry, noBoxApart: waiting ? "unplace" : "share" });
    else this.failUnsent(run.id, entry, leftTheFleet(name, why));
  }

  /**
   * The live boxes that can be given pages: not the box itself. Boxes the job still holds come first; only when there are none, a box the job had let go of
   * is taken again (with the boxes it still holds), and is given pages only if the ledger grants it, so a page is never sent to a box another job may hold.
   */
  private handOnTo(run: Run, name: string): HandOn {
    // An each-box job has no page to give another box, and a follower's pages are placed by `same-box.ts`, so neither takes one back.
    if (run.request.eachBox || run.request.sameBoxAs !== undefined) return onTo([]);
    const others = this.liveBoxes(run).filter((box) => box !== name);
    const held = others.filter((box) => !run.released.has(box));
    if (held.length) return onTo(held);
    const back = others.filter((box) => run.released.has(box));
    if (!back.length) return onTo([]);
    try {
      return this.takeAgain(run, back);
    } catch (error) {
      this.d.log(`${run.id}: boxes not taken again, will not be handed pages: ${(error as Error).message}`);
      return onTo([]);
    }
  }

  /** Those of the boxes `back`, which the job let go of, that the ledger grants it again. */
  private takeAgain(run: Run, back: string[]): HandOn {
    const mine = run.state.boxes.filter((box) => !run.released.has(box));
    let taking = back;
    let followerHasBoxes = false;
    let claim = this.d.claims.retake(run.request, [...mine, ...taking]);
    if (!claim.claimed) {
      const { heldBy } = claim;
      // A follower lets a box go when its share there is done, so a page with no box to go to now waits for it and is not failed.
      followerHasBoxes = Object.values(heldBy).flat().some((holder) => this.follows(holder, run.id));
      taking = back.filter((box) => !(box in heldBy));
      if (!taking.length) return onTo([], followerHasBoxes);
      claim = this.d.claims.retake(run.request, [...mine, ...taking]);
      if (!claim.claimed) return onTo([], followerHasBoxes);
    }
    for (const box of taking) run.released.delete(box);
    return onTo(taking, followerHasBoxes);
  }

  private async leaveRefusing(run: Run, name: string, row: Refusal[]): Promise<void> {
    const health = await this.d.health(run.boxes.get(name)!).catch(() => null);
    // The drift record may have taken the box out while it was being asked.
    if (run.state.dropped.some((d) => d.box === name)) return;
    this.leave(run, name, refusingReason(row, health));
    this.persist(run);
  }

  /**
   * One facts read (A11-283): the play's result for the box, refused if it changed anything or is not whole, then the record under `results/` and the box's
   * entry in the facts file. A read that fails is a failed entry with the reason and the job goes on with the other boxes; the box keeps its last facts, stale.
   */
  private async readOne(run: Run, name: string, entry: CaptureEntry): Promise<void> {
    const box = run.boxes.get(name)!;
    const outcome = await this.factsOutcome(box);
    const at = this.iso();
    const attempt: Attempt = { box: name, job: run.id, at, ...("facts" in outcome ? { facts: outcome.facts } : { error: outcome.error }) };
    const error = entryError(name, outcome, this.fileFacts(attempt));
    const record: FactsRecord = { readAt: at, worker: name, status: error === null ? "done" : "failed", changed: outcome.changed,
      ...("facts" in outcome ? { facts: outcome.facts } : {}), ...(error === null ? {} : { error }) };
    this.d.store.writeRecord(run.id, entry.file, record);
    entry.finishedAt = at;
    entry.status = error === null ? "done" : "failed";
    if (error !== null) {
      entry.error = error;
      run.state.dropped.push({ box: name, reason: error });
    }
    this.persist(run);
  }

  private async factsOutcome(box: Box): Promise<{ facts: BoxFacts; changed: number } | { error: string; changed: number | null }> {
    let read: PlayRead;
    try { read = await this.d.readFacts(box); } catch (error) { return { error: String((error as Error).message), changed: null }; }
    if (read.changed !== 0) return { error: `the facts play changed ${read.changed} ${read.changed === 1 ? "thing" : "things"} on ${box.name}; it must change nothing`, changed: read.changed };
    const parsed = parseFacts(read.output);
    return "refusal" in parsed ? { error: `the facts of ${box.name} could not be read: ${parsed.refusal}`, changed: read.changed } : { facts: parsed.facts, changed: read.changed };
  }

  /** Put an attempt in the facts file. Returns why it did not land, or null when it did: a file that cannot be read is left alone, and the entry says so. */
  private fileFacts(attempt: Attempt): string | null {
    try {
      const filed = recordAttempt(this.d.factsFile, attempt);
      return filed.ok ? null : `${filed.reason}, so it was left alone`;
    } catch (error) { return `${this.d.factsFile} was not written: ${(error as Error).message}`; }
  }

  /** A read that was never made, as a failed entry that says why. The facts file is not touched: the box was not asked. */
  private failFactsUnsent(id: string, entry: CaptureEntry, error: string): void {
    entry.status = "failed";
    entry.error = error;
    entry.finishedAt = this.iso();
    this.d.store.writeRecord(id, entry.file, { readAt: entry.finishedAt, worker: entry.box, status: "failed", changed: null, error } satisfies FactsRecord);
  }

  /** What a recorded capture says of its box, and of the boxes that failed the same page before it. */
  private settleBox(run: Run, name: string, outcome: Outcome, entry: CaptureEntry): void {
    // A foreign window neither ends nor adds to the row here: `countSecondWindow` counts it.
    if (outcome !== "foreign-window") run.refusals.delete(name);
    if (outcome === "either-failed" && !capturedOnAnotherBox(run.state.captures, entry)) {
      run.unproven.set(name, [...(run.unproven.get(name) ?? []), entry]);
      return;
    }
    this.countAgainst(run, name, outcome, entry);
    if (outcome !== "done") return;
    run.unproven.delete(name);
    this.countProvenByThis(run, entry);
  }

  /** A page one box has now captured was not what failed it on the others: each fault of theirs that waited for this counts now. */
  private countProvenByThis(run: Run, success: CaptureEntry): void {
    for (const [box, waiting] of run.unproven) {
      const proven = waiting.filter((failed) => samePageKey(failed) === samePageKey(success));
      run.unproven.set(box, waiting.filter((failed) => !proven.includes(failed)));
      for (const failed of proven) this.countAgainst(run, box, "either-failed", failed);
    }
  }

  /** Three box faults in a row take the box out of its job. */
  private countAgainst(run: Run, name: string, outcome: Outcome, entry: CaptureEntry): void {
    const streak = streakAfter(outcome, run.streak.get(name) ?? 0);
    run.streak.set(name, streak);
    if (streak < this.d.evictAfter || run.state.dropped.some((d) => d.box === name)) return;
    this.leave(run, name, `${streak} captures in a row failed on it; the last: ${entry.error ?? `HTTP ${entry.httpStatus}`}`);
  }

  /**
   * A BOX LEAVING THE FLEET MID-JOB (refusing, failing, unreachable, or off the manifest) is dropped, and hands the captures it had not yet sent to the
   * boxes that are left: a page job's pages by `reassign`, a case job's groups whole by `reassignGroups` (never a group that has begun on the box, nor one
   * pinned to it). What cannot move, or has nowhere to go, is a failed record that says `<box> left the fleet: <why>`. Its lease is let go
   * (`releaseFinished`) once the capture it may still have in flight ends, never while a capture is running on it.
   */
  private leave(run: Run, name: string, why: string): void {
    run.state.dropped.push({ box: name, reason: why });
    const error = leftTheFleet(name, why);
    this.skipMatching(run.id, run.request, run.state, name);
    if (run.request.sameBoxAs !== undefined) takeBack(run.state.captures, name);
    const { live, followerHasBoxes } = this.handOnTo(run, name);
    const waiting = this.boxesToCome(run) > 0 || followerHasBoxes;
    if ((live.length || waiting) && !staysOnItsBox(run.request)) reassign(run.state.captures, name, live, { noBoxApart: waiting ? "unplace" : "share" });
    else if (live.length) for (const { entry, error: groupError } of reassignGroups(run.state.captures, run.request.groups ?? {}, name, live).failed) this.failUnsent(run.id, entry, groupError);
    for (const entry of run.state.captures.filter((c) => c.box === name && c.status === "pending")) this.failUnsent(run.id, entry, error);
    this.persist(run);
    this.d.log(`${run.id}: ${error}`);
  }

  /** A capture that was never sent, as a failed record that says why. */
  private failUnsent(id: string, entry: CaptureEntry, error: string): void {
    entry.status = "failed";
    entry.error = error;
    entry.httpStatus = 0;
    entry.finishedAt = this.iso();
    this.d.store.writeRecord(id, entry.file, { capturedAt: entry.finishedAt, worker: entry.box, status: 0, capture: { error } });
  }

  /** Wait until the box reports idle; false when it still reported busy after `busyWaitMs`. */
  private async waitIdle(box: Box, jobId: string): Promise<boolean> {
    const until = this.d.now() + this.d.busyWaitMs;
    for (;;) {
      const health = await this.d.health(box).catch(() => null);
      if (health && health.busy === false) return true;
      if (this.d.now() >= until || this.stopping || this.d.store.isCancelled(jobId)) return false;
      await this.d.sleep(this.d.busyPollMs);
    }
  }

  /** A follower's boxes are let go as it goes, so what says it could not finish is a capture that no box can come for. */
  private failUnreached(run: Run): void {
    const unreached = unplaced(run.state.captures);
    const why = this.sameBoxOf(run).stranded ?? "none";
    for (const entry of unreached) this.failUnsent(run.id, entry, `no box was left to capture it (${why})`);
    return this.finish(run, "failed", `${unreached.length} ${unreached.length === 1 ? "capture" : "captures"} had no box left to go to (${why})`);
  }

  private conclude(run: Run): void {
    if (this.d.store.isCancelled(run.id)) return this.finish(run, "cancelled", "cancelled by request");
    if (this.stopping) return;
    // A facts job fails only when no box could be read; a box that did not answer is its own failed entry and stale in the file.
    if (isFactsJob(run.request)) {
      const failed = run.state.captures.filter((c) => c.status === "failed");
      if (failed.length === run.state.captures.length && failed.length > 0) return this.finish(run, "failed", `no box could be read: ${failed.map((c) => `${c.box}: ${c.error}`).join("; ")}`);
      return this.finish(run, "done");
    }
    if (run.request.sameBoxAs !== undefined && unplaced(run.state.captures).length) return this.failUnreached(run);
    // pending, or failed without ever being sent: the pages of a box that left
    const unserved = run.state.captures.filter((c) => c.status === "pending" || (c.status === "failed" && !c.startedAt));
    if (unserved.length && !this.liveBoxes(run).length) {
      const why = run.state.dropped.map((d) => `${d.box}: ${d.reason}`).join("; ");
      // What waited for a box to come has no record yet.
      for (const entry of unplaced(run.state.captures)) this.failUnsent(run.id, entry, `no box was left to capture it (${why})`);
      return this.finish(run, "failed", `no box was left to capture ${unserved.length} ${run.request.cases ? "cases" : "pages"}${why ? ` (${why})` : ""}`);
    }
    this.finish(run, "done");
  }

  private failRun(run: Run, reason: string): void { this.finish(run, "failed", reason); }

  private finish(run: Run, state: "done" | "failed" | "cancelled", reason?: string): void {
    run.state.state = state;
    run.state.finishedAt = this.iso();
    delete run.state.awaiting;
    this.noBoxSince.delete(run.id);
    this.passedOver.delete(run.id);
    if (reason) run.state.reason = reason;
    this.persist(run);
    const selfAgreement = selfAgreementField({ request: run.request, state: run.state, readRecord: (file) => this.d.store.readRecord(run.id, file) });
    this.d.store.writeManifest(run.id, buildManifest({ request: run.request, state: run.state, pins: this.d.pins(), selfAgreement }));
    this.d.log(`${run.id}: ${state}${reason ? `, ${reason}` : ""}`);
  }
}
