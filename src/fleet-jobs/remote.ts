/**
 * THE REMOTE HALF OF THE `fleet` COMMAND (A11-243, ADR `A11-243-adr-0001`).
 *
 *     node --import <tsx> src/fleet-jobs/remote.ts submit|recapture|status|cancel|list|tar|trial-wait|trial-told|trial-keep|trial-idle|trial-end-next|trial-end-done ...
 *
 * `cli.ts` reaches the control plane over its SSH and runs this from the service's OWN checkout, so the store is only ever read by code of the
 * same version as the service that writes it. Everything it answers is one JSON object (or list) on stdout; a refusal is a sentence on stderr and
 * one of the exit codes below. `tar` alone streams bytes: the job's `results/`, for `fleet job fetch`.
 */
import { readFileSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { readControlPlaneFleet } from "../control-plane-fleet.ts";
import { storeDirFromEnv } from "./paths.ts";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import { ledgerDirFromEnv, ledgerPathIn } from "../fleet-leases/paths.ts";
import { availability, inOrder } from "../fleet-leases/grant.ts";
import { ledgerClaims, wantOf } from "./claims.ts";
import type { Waiting } from "./claims.ts";
import { cannotUse } from "./cannot-use.ts";
import { bodyRefusal, casesRefusal } from "./cases.ts";
import { passesRefusal } from "./plan.ts";
import { idleRefusal } from "./idle.ts";
import { followerCaptures, sameBox, sourceOf } from "./same-box.ts";
import { idleBoxNotes } from "./idle-boxes.ts";
import type { IdleFleet } from "./idle-boxes.ts";
import { leaseBoxes } from "./lease-boxes.ts";
import type { AsleepRead } from "../fleet-asleep/asleep.ts";
import type { LeaseBox } from "./lease-boxes.ts";
import type { SinceRead } from "../fleet-since.ts";
import type { TrialsRead } from "../fleet-trials.ts";
import { readTrialsHere } from "../fleet-trials-here.ts";
import { LABEL_WORDS, validLabel } from "./label.ts";
import { estimateFor, queueViewOf } from "./queue-view.ts";
import { JOB_ID, JobStore, newJobId } from "./store.ts";
import { CHANNELS, diffOfPage, passesOfJob, selfAgreementOf } from "./self-agreement.ts";
import type { SelfAgreement } from "./self-agreement.ts";
import { HEARTBEAT_STALE_MS, viewJob } from "./view.ts";
import type { JobView, ServiceBeat } from "./view.ts";
import { TRIAL_LAYER, parseTrialNvda, parseTrialSpec, trialOf } from "./trial.ts";
import { readDeployPins } from "../layer-pins.ts";
import type { Trial } from "./trial.ts";
import { exitWhenFlushed } from "./exit.ts";
import { trialOfRelease } from "./trial-release.ts";
import { checkFields, fieldsIn, pinnedFields } from "./request-fields.ts";
import type { Fields } from "./request-fields.ts";
import { trialEndDone, trialEndNext, trialFigures, trialIdle, trialKeep, trialTold, trialWait } from "../fleet-trial-waits/commands.ts";
import type { Answer, TrialDeps } from "../fleet-trial-waits/commands.ts";
import { sourcesHere } from "../fleet-trial-waits/inputs.ts";
import { WaitStore, waitsPathFromEnv } from "../fleet-trial-waits/store.ts";
import { errorsFrom, LOOKBACK_MS } from "../fleet-figures/errors.ts";
import { figuresFrom } from "../fleet-figures/figures.ts";
import { readInputs } from "../fleet-figures/read.ts";
import type { Inputs } from "../fleet-figures/inputs.ts";
import { CASE_STORE_VERSION, IDLE_STORE_VERSION, SAME_BOX_STORE_VERSION, STORE_VERSION, isFactsJob, isTerminal } from "./types.ts";
import type { BoxRequest, CaseSpec, Freeze, GroupSpec, JobRequest, JobState, JobStateFile } from "./types.ts";

/** The remote half's exit codes. `cli.ts` maps them; 1 is left to Node's own "could not run". */
export const REMOTE_EXIT = { OK: 0, REFUSED: 2, UNKNOWN_JOB: 4, SERVICE_DOWN: 5, ALREADY_ENDED: 6 } as const;

export type RemoteResult = { code: number; stdout: string; stderr: string };
export type RemoteDeps = {
  store: JobStore;
  now?: () => number;
  /** The names the inventory declares, to check a named box against. */
  known?: () => string[];
  stdin?: () => string;
  /** The lease ledger, for a queued job's place and `lease list`. Without one, a queued job shows no place. */
  ledger?: LeaseLedger;
  /** What `figures` and `errors` are worked out from, with the errors since `since`. */
  fleetRecords?: (now: number, since: number) => Inputs;
  /**
   * The boxes and what keeps each out of capture, for `list` to say which are idle and why (without it, or without a ledger, `list` says nothing of them),
   * and for `lease-list`'s `boxes`.
   */
  idleFleet?: () => IdleFleet;
  /** The sweep record, for the boxes `lease-list` says are unreachable. */
  sweep?: () => SinceRead;
  /** The power-off's stamps and wake proofs: a box they call asleep is not unreachable, whatever the sweep found. */
  asleep?: () => AsleepRead;
  /** Who waits for a box and what each trial's holder was asked (A11-1092). The `trial-` commands also need the ledger, `idleFleet`, `sweep` and `asleep`. */
  waits?: WaitStore;
  /** The trial records, for `trial-keep`. */
  trials?: () => TrialsRead;
};

/** What `submit` reads on stdin, from the CLI. */
export type SubmitPayload = {
  label: string; pages: string[]; boxes: BoxRequest; passes: number; body: Record<string, unknown>; freeze: Freeze | null; submittedBy: string;
  /** A job of cases has these and no pages, one pass and an empty body. */
  cases?: CaseSpec[]; groups?: Record<string, GroupSpec>;
  /** What the CLI asks for: `nvda-worker@0.19.0`. `withResolvedTrial` replaces it by `trial` before `submit` reads the payload. */
  trialSpec?: string;
  /** `--trial-nvda`'s version (A11-813). `withResolvedTrial` moves it into `trial.nvda`. */
  trialNvda?: string;
  /** The candidate release the named boxes carry for this job: the layer, package, version and the code that release's own `code-version` answers. */
  trial?: Trial;
  /** `--every-box`, with named boxes only. */
  everyBox?: true;
  /** `--all-at-once`: the job starts only when it has every box. */
  allAtOnce?: true;
  /** Why it must have them all together; `submit` refuses `allAtOnce` without it (A11-1119). */
  allAtOnceReason?: string;
  /** `--same-box-as`: the source job. Such a submit gives no `boxes`, and `passes` only when asked for: `followerPayload` fills both from the source. */
  sameBoxAs?: string;
  /** `--idle-before`, in minutes. */
  idleBefore?: number;
  /** `--each-box`: no cases, and one pass. */
  eachBox?: true;
};

/** What `recapture` reads on stdin, from the CLI. */
export type RecapturePayload = { source: string; cases: string[]; label: string; submittedBy: string };

const labelRefusal = (label: unknown): string | null => validLabel(label) ? null : `--label is required, as the ticket key: ${LABEL_WORDS}`;
const BOX_NAME = /^[\w.-]+$/;
const MAX_PASSES = 10;

const ok = (value: unknown): RemoteResult => ({ code: REMOTE_EXIT.OK, stdout: `${JSON.stringify(value)}\n`, stderr: "" });
const refuse = (why: string, code: number = REMOTE_EXIT.REFUSED): RemoteResult => ({ code, stdout: "", stderr: `${why}\n` });

export function readBeat(store: JobStore): ServiceBeat | null {
  try { return JSON.parse(readFileSync(store.servicePath(), "utf8")) as ServiceBeat; } catch { return null; }
}

/** A job is only accepted when something is running it: the heartbeat is fresh. A job that nothing runs would sit `queued` for ever. */
export function serviceRefusal(store: JobStore, now: number): string | null {
  const beat = readBeat(store);
  if (!beat) return "the fleet job service is not running (no heartbeat): nothing would run this job, so it was not accepted";
  const age = now - Date.parse(beat.heartbeatAt);
  return age < HEARTBEAT_STALE_MS ? null : `the fleet job service is not running (last heartbeat ${Math.round(age / 1000)}s ago): nothing would run this job, so it was not accepted`;
}

/** `--every-box` asks for all of a named set, so it says nothing beside a count or `ready`: ignored, it would let a gate believe it was protected. */
const everyBoxRefusal = ({ everyBox, boxes }: SubmitPayload): string | null => everyBox !== undefined && boxes.kind !== "named"
  ? "--every-box is for --boxes with box names: a count or `ready` names no set of boxes that must all be there"
  : null;

/** The first thing wrong with the boxes a submit asked for, and with how many passes they can carry. */
function boxesRefusal(p: SubmitPayload, known: (() => string[]) | null): string | null {
  const { boxes } = p;
  if (boxes.kind === "count" && !(Number.isInteger(boxes.count) && boxes.count >= 1)) return "--boxes is a whole number of boxes (at least 1), `ready`, or a list of box names";
  if (boxes.kind === "named") {
    const bad = boxes.names.find((name) => !BOX_NAME.test(name));
    if (bad !== undefined || !boxes.names.length) return `--boxes names a box that is not a worker name: ${JSON.stringify(bad ?? "")}`;
    if (new Set(boxes.names).size !== boxes.names.length) return "--boxes names a box twice";
    let declared: string[] = [];
    try { declared = known ? known() : boxes.names; } catch (error) { return `the inventory could not be read to check the box names: ${(error as Error).message}`; }
    const unknown = boxes.names.filter((name) => !declared.includes(name));
    if (unknown.length) return `not boxes in the inventory: ${unknown.join(", ")}`;
  }
  if (boxes.kind === "ready") return null;
  return passesRefusal(boxes.kind === "named" ? boxes.names.length : boxes.count, p.passes);
}

/** The first thing wrong with a freeze reference, or null: it must name a commit and a time, and the time must not be ahead of now. */
function freezeRefusal(freeze: Freeze | null, now: number): string | null {
  if (!freeze) return null;
  const named = Date.parse(freeze.namedAt);
  if (typeof freeze.commit !== "string" || Number.isNaN(named)) return "the freeze reference has no commit and namedAt";
  return named > now ? `the freeze reference is named in the future (${freeze.namedAt}): a freeze names what was fixed BEFORE the captures` : null;
}

/** A job of cases takes its URLs and bodies from the cases, so a page list, passes or a job body beside them are refused. */
function caseJobRefusal(p: SubmitPayload, known: (() => string[]) | null): string | null {
  if (p.pages?.length || p.passes !== 1 || Object.keys(p.body ?? {}).length) return "a job of cases takes its bodies from the cases: it has no pages, passes or job body";
  return casesRefusal(p.cases, p.groups) ?? everyBoxRefusal(p) ?? boxesRefusal(p, known);
}

/** The first thing wrong with the trial a submit asks for, or null: it is for page jobs, and its release must have been resolved to a code. */
function trialRefusal(p: SubmitPayload): string | null {
  if (p.trial === undefined && p.trialSpec === undefined) return p.trialNvda === undefined ? null : "--trial-nvda is only for a --trial";
  if (p.cases !== undefined) return "a job of cases takes no --trial: it is a measurement of pages on the boxes that carry the release";
  if (p.trialSpec !== undefined || p.trialNvda !== undefined) return "--trial was not resolved to a release's code, so the job was not accepted";
  return trialOf(p.trial) === null ? "the trial in this submit is not a layer, package, exact version and worker code" : null;
}

export const ALL_AT_ONCE_NEEDS_REASON = "--all-at-once needs its reason: --all-at-once \"<why the proof needs every box together>\". " +
  "For the same box for the same page as another job, use --same-box-as <job>, which holds no box idle.";

/** Whether `text` says why: not blank, and not the next option or a page that `--all-at-once` would otherwise swallow. */
export const isReason = (text: unknown): text is string => typeof text === "string" && text.trim() !== "" && !/^(-|https?:\/\/)/.test(text.trim());

/** `--all-at-once` says why, and waits for a number of boxes, which `ready` does not name. */
function allAtOnceRefusal({ allAtOnce, allAtOnceReason, boxes }: SubmitPayload): string | null {
  if (allAtOnce === undefined) return null;
  if (allAtOnce !== true) return "allAtOnce is true or absent";
  if (!isReason(allAtOnceReason)) return ALL_AT_ONCE_NEEDS_REASON;
  return boxes?.kind === "ready" ? "--all-at-once is for a number of boxes or box names: `ready` names no number to wait for" : null;
}

/** The first thing wrong with `--all-at-once`, `--idle-before` or `--each-box`, or null. */
function submitOptionsRefusal(payload: SubmitPayload): string | null {
  const atOnce = allAtOnceRefusal(payload);
  if (atOnce) return atOnce;
  const { idleBefore, eachBox, cases, passes } = payload;
  const idle = idleBefore === undefined ? null : idleRefusal(idleBefore);
  if (idle || eachBox === undefined) return idle;
  if (eachBox !== true) return "eachBox is true or absent";
  if (cases !== undefined) return "--each-box cannot be used with --cases: a group of cases is held to one box";
  return passes === 1 ? null : "--each-box cannot be used with --passes: the boxes are the passes";
}

/** A request with an option an older service would ignore is written at a version that service refuses. */
function versionOf({ idleBefore, eachBox, cases, sameBoxAs }: SubmitPayload): JobRequest["version"] {
  if (sameBoxAs !== undefined) return SAME_BOX_STORE_VERSION;
  if (idleBefore !== undefined || eachBox) return IDLE_STORE_VERSION;
  return cases ? CASE_STORE_VERSION : STORE_VERSION;
}

/** The first thing wrong with a submit, in words, or null. */
export function submitRefusal(p: SubmitPayload, { now, known }: { now: number; known: (() => string[]) | null }): string | null {
  const label = labelRefusal(p.label);
  if (label) return label;
  const option = trialRefusal(p) ?? submitOptionsRefusal(p);
  if (option) return option;
  if (p.cases !== undefined) return caseJobRefusal(p, known) ?? freezeRefusal(p.freeze, now);
  if (!Array.isArray(p.pages) || !p.pages.length) return "no pages were given";
  if (!Number.isInteger(p.passes) || p.passes < 1 || p.passes > MAX_PASSES) return `--passes is a whole number from 1 to ${MAX_PASSES}`;
  // A follower's boxes and passes are its source's, which were checked when that job was submitted.
  const boxes = p.sameBoxAs === undefined ? everyBoxRefusal(p) ?? boxesRefusal(p, known) : null;
  return boxes ?? bodyRefusal(p.body) ?? freezeRefusal(p.freeze, now);
}

/** What `--same-box-as` cannot stand beside: each says which boxes, or how they are booked, and the source says that. */
const BESIDE_SAME_BOX: [keyof SubmitPayload, string][] = [["boxes", "--boxes"], ["cases", "--cases"], ["allAtOnce", "--all-at-once"], ["everyBox", "--every-box"],
  ["eachBox", "--each-box"], ["idleBefore", "--idle-before"]];

export const besideSameBoxRefusal = (option: string): string => `--same-box-as cannot be used with ${option}: the job it names decides the boxes`;

/** Why the job named by `--same-box-as` cannot be followed, or null. */
function sourceRefusal(store: JobStore, id: string, source: JobRequest, state: JobStateFile | null): string | null {
  if (source.cases) return `--same-box-as ${id} is a job of cases: capture them again with fleet job recapture`;
  if (isFactsJob(source)) return `--same-box-as ${id} is a facts job, which captures no page`;
  if (source.eachBox) return `--same-box-as ${id} is an --each-box job: submit it again with --each-box and the same box names`;
  const ended = state ? isTerminal(state.state) : store.isCancelled(id);
  const captured = state?.captures.some((c) => c.startedAt !== undefined && (c.status === "done" || c.status === "failed"));
  return ended && !captured ? `--same-box-as ${id} ended without capturing any page` : null;
}

/** A `--same-box-as` submit with the source's boxes, and its passes where none were asked for; or the first thing wrong with it, in words. */
function followerPayload(p: SubmitPayload, store: JobStore): SubmitPayload | string {
  const id = p.sameBoxAs!;
  const beside = BESIDE_SAME_BOX.find(([field]) => p[field] !== undefined);
  if (beside) return besideSameBoxRefusal(beside[1]);
  if (!JOB_ID.test(id)) return `--same-box-as takes a job ID (fj-<time>-<hex>), not ${JSON.stringify(id)}`;
  const source = store.readRequest(id);
  const state = store.readState(id);
  if (!source) return `--same-box-as ${id}: there is no such job`;
  if (!source.ok || (state && !state.ok)) return `--same-box-as ${id} cannot be read`;
  const refusal = sourceRefusal(store, id, source.value, state?.ok ? state.value : null);
  if (refusal) return refusal;
  const passes = p.passes ?? source.value.passes;
  if (passes > source.value.passes) return `--passes ${passes} is more than the ${source.value.passes} of ${id}`;
  const missing = (p.pages ?? []).find((page) => !source.value.pages.includes(page));
  return missing === undefined ? { ...p, boxes: source.value.boxes, passes } : `--same-box-as ${id} has no page ${missing}`;
}

/** The payload as the request keeps it: the CLI's `trialSpec` was resolved to `trial` before `submit`, so it is not stored. */
function withoutTrialSpec(payload: SubmitPayload): Omit<SubmitPayload, "trialSpec" | "trialNvda"> {
  const copy = { ...payload };
  delete copy.trialSpec;
  delete copy.trialNvda;
  return copy;
}

/**
 * What the new job's place says it cannot use, so that it holds up no other box from the start (A11-1114). Records that cannot be read refuse no job: the
 * place then reserves every box until the service's next look.
 */
function waitingAtSubmit(request: JobRequest, idleFleet: RemoteDeps["idleFleet"]): Waiting | undefined {
  if (!idleFleet) return undefined;
  try { return { want: wantOf(request.boxes), cannotUse: cannotUse(request, idleFleet()) }; } catch { return undefined; }
}

/** A new follower's place names the boxes its source is known to use. */
const followerWaiting = (store: JobStore, { pages, passes }: JobRequest, source: string): Waiting =>
  ({ want: { named: sameBox(sourceOf(store, source), { captures: followerCaptures(pages, passes), dropped: [] }).wanted } });

/**
 * A new job joins the ledger's queue BEFORE its request is written (A11-834): from here on auto-off sees which boxes it wants, though the service may not look
 * for minutes. Written the other way round, the service could take the lease first and the late entry would stay beside it. A ledger that is busy or unreadable
 * does not refuse the job, since the service queues it on its next look; the words say so, and are empty otherwise.
 */
export function queueAndWrite({ store, ledger, idleFleet }: Pick<RemoteDeps, "store" | "ledger" | "idleFleet">, request: JobRequest): string {
  const claims = ledger ? ledgerClaims(ledger) : null;
  let unqueued = "";
  try {
    claims?.enqueue(request, request.sameBoxAs === undefined ? waitingAtSubmit(request, idleFleet) : followerWaiting(store, request, request.sameBoxAs));
    if (claims && claims.place(request.id) === null) unqueued = "the lease ledger is unreadable";
  } catch (cause) { unqueued = (cause as Error).message; }
  try { store.writeRequest(request); } catch (error) {
    // The write's own failure is what is said: an entry that stays behind lapses at its grace.
    try { claims?.release(request.id); } catch { /* see above */ }
    throw error;
  }
  return unqueued && `${request.id} is not in the lease queue yet, so auto-off cannot see it until the service does: ${unqueued}\n`;
}

function submit(deps: Required<Pick<RemoteDeps, "store" | "now">> & RemoteDeps): RemoteResult {
  let payload: SubmitPayload;
  try { payload = JSON.parse(deps.stdin?.() ?? "") as SubmitPayload; } catch (cause) { return refuse(`submit reads a JSON request on stdin: ${(cause as Error).message}`); }
  const now = deps.now();
  if (payload.sameBoxAs !== undefined) {
    const followed = followerPayload(payload, deps.store);
    if (typeof followed === "string") return refuse(followed);
    payload = followed;
  }
  const why = submitRefusal(payload, { now, known: deps.known ?? null });
  if (why) return refuse(why);
  const down = serviceRefusal(deps.store, now);
  if (down) return refuse(down, REMOTE_EXIT.SERVICE_DOWN);
  const accepted = withoutTrialSpec(payload);
  const request: JobRequest = {
    version: versionOf(payload), id: newJobId(new Date(now)), ...accepted, ...(payload.cases ? { groups: payload.groups ?? {} } : {}),
    submittedAt: new Date(now).toISOString() };
  const warning = queueAndWrite(deps, request);
  return { ...ok({ id: request.id }), stderr: warning };
}

/** Each named case as the re-capture runs it: the same URL and body, one attempt on, in its group, with the group pinned to the box it was captured on. */
function pinnedCases(source: JobRequest, captured: JobStateFile, ids: string[]): { cases: CaseSpec[]; groups: Record<string, GroupSpec> } | string {
  const cases: CaseSpec[] = [];
  const groups: Record<string, GroupSpec> = {};
  for (const id of ids) {
    const was = source.cases!.find((c) => c.id === id)!;
    const group = was.group ?? id;
    const box = captured.captures.find((c) => c.case === id)?.box;
    if (!box) return `case ${id} of ${source.id} was never placed on a box`;
    groups[group] = { box };
    cases.push({ id, url: was.url, body: was.body, group, attempt: (was.attempt ?? 1) + 1 });
  }
  return { cases, groups };
}

/** The first group whose pinned box the inventory no longer has, in words, or null. */
function goneBoxRefusal(groups: Record<string, GroupSpec>, known: (() => string[]) | null): string | null {
  let declared: string[] | null;
  try { declared = known ? known() : null; } catch (error) { return `the inventory could not be read to check the boxes: ${(error as Error).message}`; }
  const gone = declared && Object.entries(groups).find(([, spec]) => !declared.includes(spec.box!));
  return gone ? `group ${gone[0]} was captured on ${gone[1].box}, which is not in the inventory now: submit the whole group as a new job` : null;
}

/**
 * The job a re-capture asks for: the named cases of a `done` case job, each pinned to the box its group was captured on, as a new job that names its
 * source. The first thing wrong with it is returned as words.
 */
export function recaptureRequest(p: RecapturePayload, { store, now, known, view }: { store: JobStore; now: number; known: (() => string[]) | null; view: JobView }): JobRequest | string {
  const label = labelRefusal(p.label);
  if (label) return label;
  if (view.state !== "done") return `job ${p.source} is ${view.state}: only a job that is done can be re-captured`;
  const source = store.readRequest(p.source);
  const state = store.readState(p.source);
  if (!source?.ok || !state?.ok) return `job ${p.source} cannot be read to re-capture it`;
  if (!source.value.cases) return `job ${p.source} is a job of pages: only a job of cases can be re-captured`;
  const ids = [...new Set(p.cases)];
  if (!ids.length) return "no cases were named: give --cases <id,id,...>";
  const unknown = ids.filter((id) => !source.value.cases!.some((c) => c.id === id));
  if (unknown.length) return `job ${p.source} has no case ${unknown.join(", ")}`;
  const pinned = pinnedCases(source.value, state.value, ids);
  if (typeof pinned === "string") return pinned;
  const gone = goneBoxRefusal(pinned.groups, known);
  if (gone) return gone;
  const names = [...new Set(Object.values(pinned.groups).map((spec) => spec.box!))];
  return {
    version: CASE_STORE_VERSION, id: newJobId(new Date(now)), label: p.label, pages: [], boxes: { kind: "named", names }, passes: 1, body: {},
    freeze: source.value.freeze, submittedBy: p.submittedBy, submittedAt: new Date(now).toISOString(), ...pinned, recaptureOf: p.source,
  };
}

/** The inventory's box names for an estimate to choose a count from; empty when the inventory could not be read, and the estimate then says so. */
function fleetOf(deps: Pick<RemoteDeps, "known">): string[] {
  try { return deps.known?.() ?? []; } catch { return []; }
}

function viewOf(deps: Pick<RemoteDeps, "store" | "ledger" | "known" | "idleFleet">, id: string, now: number): JobView | RemoteResult {
  const { store } = deps;
  if (!JOB_ID.test(id)) return refuse(`${JSON.stringify(id)} is not a job ID (fj-<time>-<hex>)`, REMOTE_EXIT.UNKNOWN_JOB);
  const request = store.readRequest(id);
  const state = store.readState(id);
  if (!request && !state) return refuse(`no job ${id}`, REMOTE_EXIT.UNKNOWN_JOB);
  const placeholder: JobRequest = {
    version: STORE_VERSION, id, label: "(unreadable)", pages: [], boxes: { kind: "ready" }, passes: 0, body: {}, freeze: null, submittedBy: "",
    submittedAt: new Date(Date.UTC(+id.slice(3, 7), +id.slice(7, 9) - 1, +id.slice(9, 11), +id.slice(12, 14), +id.slice(14, 16), +id.slice(16, 18))).toISOString(),
  };
  const queue = deps.ledger && request?.ok && !state ? queueViewOf({ ledger: deps.ledger, store, now, fleet: fleetOf(deps), idleFleet: deps.idleFleet }, id) : null;
  return viewJob({
    request: request?.ok ? request.value : placeholder,
    state: state?.ok ? state.value : null,
    cancelled: store.isCancelled(id),
    beat: readBeat(store), now, storeDir: store.dir, queue,
    selfAgreement: selfAgreementOfManifest(store.readManifest(id)),
    sourceState: sourceStateOf(store, request?.ok ? request.value.sameBoxAs : undefined),
  });
}

function sourceStateOf(store: JobStore, id: string | undefined): string | undefined {
  if (id === undefined) return undefined;
  const state = store.readState(id);
  if (!state) return store.readRequest(id) ? "queued" : "gone";
  return state.ok ? state.value.state : "unreadable";
}

/** What the manifest of an ended job says of its self-agreement; null for a job with no manifest yet. */
const selfAgreementOfManifest = (manifest: Record<string, unknown> | null): { selfAgreement: SelfAgreement | null; selfAgreementReason?: string } | null =>
  manifest && "selfAgreement" in manifest
    ? { selfAgreement: (manifest.selfAgreement as SelfAgreement | null) ?? null, ...(typeof manifest.selfAgreementReason === "string" ? { selfAgreementReason: manifest.selfAgreementReason } : {}) }
    : null;

/** `diff <id> [--page <url>]`: the differing items of one page side by side, or the pages that differ, worst first. Read-only. */
function diff(rest: string[], deps: RemoteDeps, now: number): RemoteResult {
  const { values, positionals } = parseArgs({ args: rest, options: { page: { type: "string" } }, allowPositionals: true, strict: true });
  if (positionals.length !== 1) return refuse("diff takes one job ID and, optionally, --page <url>");
  const id = positionals[0]!;
  const view = viewOf(deps, id, now);
  if (isResult(view)) return view;
  const request = deps.store.readRequest(id);
  const state = deps.store.readState(id);
  if (!request?.ok || !state?.ok) return refuse(`${id} has no readable request and state to compare`);
  const passes = passesOfJob(request.value, state.value.captures, (file) => deps.store.readRecord(id, file));
  if (typeof passes === "string") return refuse(`${id}: ${passes}`);
  return values.page !== undefined ? diffOnePage(id, values.page, passes) : diffPageList(id, passes);
}

type JobPasses = Exclude<ReturnType<typeof passesOfJob>, string>;

function diffOnePage(id: string, url: string, passes: JobPasses): RemoteResult {
  const page = passes.find((p) => p.page === url);
  if (!page) return refuse(`${id} has no page ${JSON.stringify(url)}`);
  const shown = diffOfPage(page.passes);
  if (typeof shown === "string") return refuse(`${url}: ${shown}`);
  const { channels, unreached } = shown;
  return ok({ job: id, page: page.page, channels: Object.fromEntries(CHANNELS.map((c) => [c, { agreed: channels[c].agreed, units: channels[c].units, rows: channels[c].rows, ...(unreached[c] ? { incomplete: true, unreached: unreached[c] } : {}) }])) });
}

/** The pages with any difference, worst first, each with its differing units per channel. */
function diffPageList(id: string, passes: JobPasses): RemoteResult {
  const report = selfAgreementOf(passes);
  const differing = report.pages.filter((p) => p.overall.agreed < p.overall.units)
    .sort((a, b) => (a.overall.rate ?? 1) - (b.overall.rate ?? 1))
    .map((p) => ({ page: p.page, differing: p.overall.units - p.overall.agreed, ...(p.incomplete.length ? { incomplete: p.incomplete } : {}), channels: Object.fromEntries(CHANNELS.filter((c) => p.channels[c].agreed < p.channels[c].units).map((c) => [c, p.channels[c].units - p.channels[c].agreed])) }));
  const incomplete = report.pages.filter((p) => p.incomplete.length).map((p) => ({ page: p.page, channels: p.incomplete }));
  return ok({ job: id, pagesCompared: report.pagesCompared, notCompared: report.notCompared, differing, ...(incomplete.length ? { incomplete } : {}) });
}

const isResult = (value: JobView | RemoteResult): value is RemoteResult => "code" in value;

function recapture(deps: Required<Pick<RemoteDeps, "store" | "now">> & RemoteDeps): RemoteResult {
  let payload: RecapturePayload;
  try { payload = JSON.parse(deps.stdin?.() ?? "") as RecapturePayload; } catch (cause) { return refuse(`recapture reads a JSON request on stdin: ${(cause as Error).message}`); }
  const now = deps.now();
  const view = viewOf({ store: deps.store }, payload.source, now);
  if (isResult(view)) return view;
  const request = recaptureRequest(payload, { store: deps.store, now, known: deps.known ?? null, view });
  if (typeof request === "string") return refuse(request);
  const down = serviceRefusal(deps.store, now);
  if (down) return refuse(down, REMOTE_EXIT.SERVICE_DOWN);
  const warning = queueAndWrite(deps, request);
  return { ...ok({ id: request.id, recaptureOf: request.recaptureOf, boxes: request.boxes }), stderr: warning };
}

function cancel(deps: RemoteDeps, id: string, now: number): RemoteResult {
  const { store } = deps;
  const view = viewOf({ store }, id, now);
  if (isResult(view)) return view;
  if (isTerminal(view.state)) return refuse(`job ${id} has already ended (${view.state}), so it cannot be cancelled`, REMOTE_EXIT.ALREADY_ENDED);
  store.markCancelled(id, new Date(now).toISOString());
  return ok({ id, cancelRequested: true, state: view.state });
}

function list({ store, ledger, idleFleet }: RemoteDeps, { label, state, limit }: { label?: string; state?: string; limit: number }, now: number): RemoteResult {
  const views = store.list().reverse().flatMap((id) => { const v = viewOf({ store }, id, now); return isResult(v) ? [] : [v]; });
  const chosen = views.filter((v) => (!label || v.label === label) && (!state || v.state === state)).slice(0, limit);
  const rows = chosen.map(({ id, label: l, state: s, submittedAt, startedAt, finishedAt, total, done, failed }) => ({ id, label: l, state: s, submittedAt, startedAt, finishedAt, total, done, failed }));
  // Of the whole fleet, whatever `--label` or `--state` chose, and on stderr so that the list on stdout stays the list.
  return { ...ok(rows), stderr: ledger && idleFleet ? idleBoxNotes({ ledger, store, fleet: idleFleet }) : "" };
}

/** `boxes` for `lease-list`. A record that cannot be read gives none for the whole fleet, and says why: a row partly known would read as free. */
function boxesOf({ idleFleet, sweep, asleep }: RemoteDeps): { boxes: LeaseBox[] } | { boxes: null; boxesUnread: string } {
  if (!idleFleet || !sweep || !asleep) return { boxes: null, boxesUnread: "no fleet records are configured" };
  try {
    return { boxes: leaseBoxes(idleFleet(), sweep(), asleep()) };
  } catch (error) {
    return { boxes: null, boxesUnread: (error as Error).message };
  }
}

/** `fleet lease list`: the live leases and the queue in the order it is served, each waiter with its place and estimated start, and each box. Read-only. */
function leaseList(deps: RemoteDeps, now: number): RemoteResult {
  if (!deps.ledger) return refuse("no lease ledger is configured");
  const read = deps.ledger.live();
  if (!read.ok) return refuse(read.reason);
  const at = { ledger: deps.ledger, store: deps.store, now, fleet: fleetOf(deps) };
  const queue = inOrder(read.ledger.queue).map((w, i) => {
    const estimate = estimateFor(at, w.id);
    return { ...w, place: i + 1, of: read.ledger.queue.length, estimatedStart: estimate.estimatedStart === null ? null : new Date(estimate.estimatedStart).toISOString(),
      estimateReason: estimate.reason, waitingOn: availability(read.ledger, w.id, at.fleet).waitingOn };
  });
  return ok({ at: new Date(now).toISOString(), leases: read.ledger.leases, queue, ...boxesOf(deps) });
}

/** `figures`: the fleet's figures now, from what the control plane already holds. Read-only, and no box is asked anything. */
function figures(deps: RemoteDeps, now: number): RemoteResult {
  if (!deps.fleetRecords) return refuse("no fleet records are configured");
  return ok({ at: new Date(now).toISOString(), samples: figuresFrom(deps.fleetRecords(now, now - 60_000)) });
}

/** `errors --since <time>`: one entry for each error since then, never more than the lookback ago, and the records that could not be read. Read-only. */
function errors(rest: string[], deps: RemoteDeps, now: number): RemoteResult {
  const { values } = parseArgs({ args: rest, options: { since: { type: "string" } }, strict: true });
  const since = Date.parse(values.since ?? "");
  if (Number.isNaN(since)) return refuse("errors takes --since <time>");
  if (!deps.fleetRecords) return refuse("no fleet records are configured");
  const inputs = deps.fleetRecords(now, Math.max(since, now - LOOKBACK_MS));
  const unread = Object.entries(inputs.sources).flatMap(([source, read]) => (read ? [] : [source]));
  return ok({ at: new Date(now).toISOString(), errors: errorsFrom(inputs, since), unread });
}

const STATES: JobState[] = ["queued", "running", "done", "failed", "cancelled"];

type Handler = (rest: string[], deps: RemoteDeps, now: number) => RemoteResult;

const idCommand = (name: string, run: (deps: RemoteDeps, id: string, now: number) => RemoteResult): Handler => (rest, deps, now) =>
  rest.length === 1 ? run(deps, rest[0]!, now) : refuse(`${name} takes one job ID`);

function listCommand(rest: string[], deps: RemoteDeps, now: number): RemoteResult {
  const { values } = parseArgs({ args: rest, options: { label: { type: "string" }, state: { type: "string" }, limit: { type: "string" } }, strict: true });
  if (values.state && !STATES.includes(values.state as JobState)) return refuse(`--state is one of ${STATES.join(", ")}`);
  const limit = values.limit === undefined ? 50 : Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1) return refuse("--limit is a whole number, at least 1");
  return list(deps, { label: values.label, state: values.state, limit }, now);
}

/** A `fleet trial` command (`fleet-trial-waits/commands.ts`), with what it reads; its answer as JSON, its refusal as words. */
const trialCommand = (run: (rest: string[], deps: TrialDeps) => Answer<unknown>): Handler => (rest, deps) => {
  const { store, ledger, idleFleet, sweep, asleep, waits, trials } = deps;
  if (!ledger || !idleFleet || !sweep || !asleep || !waits || !trials) return refuse("no trial waits are configured");
  const known = deps.known ?? (() => idleFleet().boxes.map((box) => box.name));
  const answer = run(rest, { store, ledger, idleFleet, sweep, asleep, waits, trials, known, now: deps.now ?? Date.now });
  return "refusal" in answer ? refuse(answer.refusal) : ok(answer.value);
};

const COMMANDS: Record<string, Handler> = {
  submit: (_rest, deps) => submit({ ...deps, now: deps.now ?? Date.now }),
  status: idCommand("status", (deps, id, now) => { const view = viewOf(deps, id, now); return isResult(view) ? view : ok(view); }),
  diff,
  cancel: idCommand("cancel", cancel),
  recapture: (_rest, deps) => recapture({ ...deps, now: deps.now ?? Date.now }),
  list: listCommand,
  "lease-list": (_rest, deps, now) => leaseList(deps, now),
  figures: (_rest, deps, now) => figures(deps, now),
  errors,
  "trial-wait": trialCommand(trialWait),
  "trial-told": trialCommand(trialTold),
  "trial-keep": trialCommand(trialKeep),
  "trial-idle": trialCommand(trialIdle),
  "trial-end-next": trialCommand(trialEndNext),
  "trial-end-done": trialCommand(trialEndDone),
};

/** One remote command. PURE of process state: the store, the clock and stdin are handed in. */
export function remote(argv: string[], deps: RemoteDeps): RemoteResult {
  const [command, ...rest] = argv;
  const handler = Object.hasOwn(COMMANDS, command ?? "") ? COMMANDS[command!]! : null;
  if (!handler) return refuse("usage: remote.ts submit|recapture|status <id>|diff <id> [--page url]|cancel <id>|list [--label k] [--state s] [--limit n]|lease-list|figures|errors --since <time>|tar <id>|trial-wait|trial-told <ask>|trial-keep <box>|trial-idle|trial-end-next|trial-end-done <box> <outcome>");
  try {
    return handler(rest, deps, (deps.now ?? Date.now)());
  } catch (error) {
    return refuse(`${command}: ${(error as Error).message}`);
  }
}

/** `tar <id>`: the job's `results/` as a tar stream on stdout. */
function tarResults(store: JobStore, id: string): number {
  if (!JOB_ID.test(id) || !store.has(id)) { process.stderr.write(`no job ${JSON.stringify(id)}\n`); return REMOTE_EXIT.UNKNOWN_JOB; }
  const run = spawnSync("tar", ["-C", store.resultsDir(id), "-cf", "-", "."], { stdio: ["ignore", "inherit", "inherit"] });
  return run.status ?? 1;
}

/**
 * The submit payload with its `--trial` asked of npm: a payload that names `trialSpec` leaves with `trial` (the release's own worker code) in its place,
 * or with the spec still there when the release cannot be resolved, which `submit` refuses. A `trial` the CLI sent itself is dropped first, so the code is
 * always the one this plane read from the release.
 */
export async function withResolvedTrial(text: string, resolve: (version: string) => Promise<Trial | { refusal: string }> = trialOfRelease): Promise<string> {
  let payload: SubmitPayload;
  try { payload = JSON.parse(text) as SubmitPayload; } catch { return text; }
  if (typeof payload !== "object" || payload === null) return text;
  const { trialSpec, trialNvda } = payload;
  const rest: Partial<SubmitPayload> = { ...payload };
  delete rest.trial;
  delete rest.trialSpec;
  // Without a `trialSpec` there is nothing to move `trialNvda` into: it stays, and `submit` refuses it.
  if (trialSpec === undefined) return "trial" in payload ? JSON.stringify(rest) : text;
  delete rest.trialNvda;
  const spec = parseTrialSpec(trialSpec);
  if ("refusal" in spec) throw new Error(spec.refusal);
  const named = trialNvda === undefined ? null : parseTrialNvda(trialNvda);
  if (named && "refusal" in named) throw new Error(named.refusal);
  const resolved = await resolve(spec.version);
  if ("refusal" in resolved) throw new Error(resolved.refusal);
  return JSON.stringify({ ...rest, trial: { ...resolved, ...named } });
}

/** A submit with its trial resolved and its fields held to the release it runs on; throws the refusal of either. The release is fetched once for both. */
async function resolvedSubmit(input: string): Promise<{ text: string; warning: string }> {
  let trialFields: Fields | null = null;
  const text = await withResolvedTrial(input, (version) => trialOfRelease(version, { alsoRead: async (dir) => { trialFields = await fieldsIn(dir); } }));
  let asked: SubmitPayload;
  // What is not JSON is refused by `submit` itself, in its own words.
  try { asked = JSON.parse(text) as SubmitPayload; } catch { return { text, warning: "" }; }
  const pinnedVersion = () => readDeployPins().layers[TRIAL_LAYER]!.version;
  return { text, warning: await checkFields(asked ?? {}, { trialFields, pinned: pinnedFields, pinnedVersion }) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  const store = new JobStore(storeDirFromEnv());
  const argv = process.argv.slice(2);
  if (argv[0] === "tar") process.exit(tarResults(store, argv[1] ?? ""));
  // Read once for the process: `lease-list` needs the inventory for its estimates and again for its boxes.
  let inventory: ReturnType<typeof readControlPlaneFleet> | undefined;
  const boxes = () => {
    const { workers, refusal } = (inventory ??= readControlPlaneFleet());
    if (refusal !== null) throw new Error(refusal);
    return workers;
  };
  const known = (): string[] => boxes().map((w) => w.name);
  const ledgerPath = ledgerPathIn(ledgerDirFromEnv());
  const ledger = new LeaseLedger(ledgerPath);
  // The record paths are the control plane's own unless a test names others.
  const { idleFleet, sweep, asleep } = sourcesHere(process.env, boxes);
  const waits = new WaitStore(waitsPathFromEnv());
  const trials = () => readTrialsHere(process.env.A11Y_FLEET_TRIALS_FILE);
  const trialRead = (now: number) => trialFigures({ store, ledger, idleFleet, sweep, asleep, waits, trials, known, now: () => now });
  const fleetRecords = (now: number, since: number): Inputs =>
    readInputs({ storeDir: store.dir, ledgerPath, now, since, inventory: boxes, trialIdle: () => trialRead(now) });
  let input = argv[0] === "submit" ? readFileSync(0, "utf8") : "";
  if (argv[0] === "submit") {
    try {
      const submitted = await resolvedSubmit(input);
      input = submitted.text;
      process.stderr.write(submitted.warning);
    } catch (error) {
      process.stderr.write(`submit: ${(error as Error).message}\n`);
      await exitWhenFlushed(REMOTE_EXIT.REFUSED);
    }
  }
  const result = remote(argv, { store, known, ledger, fleetRecords, idleFleet, sweep, asleep, waits, trials, stdin: () => argv[0] === "submit" ? input : readFileSync(0, "utf8") });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  await exitWhenFlushed(result.code);
}
