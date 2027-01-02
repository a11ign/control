/**
 * THE `fleet` COMMAND: submit fleet work, and follow it by job ID (A11-243, ADR `A11-243-adr-0001`).
 *
 *     fleet capture submit --pages <file>|<url>... --boxes <N>|ready|<name,name> --label <ticket key> [--every-box] [--passes N] [--steps N] [--trial nvda-worker@<version> [--trial-nvda <version>]]
 *                          [--probe tables,typing,dialog] [--body-json <file>] [--freeze <freeze.json>] [--idle-before <minutes>] [--each-box] [--all-at-once "<why>"]
 *     fleet capture submit --pages <file>|<url>... --same-box-as <job> --label <ticket key> [--passes N] [--steps N] [--trial ...] [--probe ...] [--body-json <file>] [--freeze <freeze.json>]
 *       --allow-unreachable   submits a page that answers 400 or above, or not at all, which is refused otherwise (A11-1160)
 *       --same-box-as <job>   to compare two jobs: each page and pass on the box that read it there; no box waits for another
 *       --all-at-once "<why>" only when the proof is about the whole set of boxes: the job starts when every box is free
 *     fleet capture submit --cases <file> --boxes <N>|ready|<name,name> --label <ticket key> [--freeze <freeze.json>] [--every-box] [--idle-before <minutes>]
 *     fleet job recapture <id> --cases <case id,case id> --label <ticket key>
 *     fleet job status <id> [--json]
 *     fleet job diff <id> [--page <url>] [--json]
 *     fleet job wait <id> --timeout <90s|30m|2h>
 *     fleet job cancel <id>
 *     fleet job list [--label <key>] [--state <s>] [--json]
 *     fleet job fetch <id> --to <dir>
 *     fleet job agreement --dir <fetched job dir> [--without-page <url>]... [--json]    (local, read-only: recomputes the self-agreement report from a fetched job)
 *     fleet lease list [--json]
 *     fleet facts submit --boxes <N>|all|<name,name> --label <ticket key>
 *     fleet facts show [--json] [--boxes <name,name>]
 *     fleet trial wait --label <ticket key> --boxes <N>|--box <name,name>|--stop [--json]    (A11-1092: who waits for a box; the asks nobody was told)
 *     fleet trial told <ask id> [--json]
 *     fleet trial keep <box> --label <holder> --for <time> --reason "<why>" [--json]
 *     fleet trial idle [--json]    (read-only: the idle trial boxes, who waits, each ask and notice, and their history)
 *     fleet trial notices [--json]    (A11-1159: what no holder has been told yet of its idle boxes that a queued job could use; ends nothing)
 *     fleet status [--json]    (read-only: the boxes over a threshold in the control plane's box record, as `boxAlerts`; A11-784)
 *
 * This is the thin local side. Every call runs `remote.ts` on the control plane, from the service's own checkout, over the SSH route every control
 * command already uses. What stays here is argument parsing, the wait loop and `fetch`.
 *
 * EXIT CODES of `wait`, and no wait is without an end: 0 the job is done (failed captures are records and are counted), 1 the job FAILED (the reason
 * is printed), 3 it was cancelled, 124 the timeout ran out (progress and what is left are printed; 124 is `timeout(1)`'s own), 2 usage, an unknown
 * job, or a service that could not be reached at the start.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { AgreementUsageError, agreementLines, agreementOfFetch } from "./agreement-of-fetch.ts";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { MAX_WAIT_MS, formatDuration, parseDuration } from "./duration.ts";
import { parseCasesFile } from "./cases.ts";
import { idleRefusal } from "./idle.ts";
import { hostNetworkRefusal, realHostNetwork } from "./host-network.ts";
import type { HostNetwork } from "./host-network.ts";
import { exitWhenFlushed } from "./exit.ts";
import { askPage, pagesRefusal } from "./page-answers.ts";
import type { AskPage } from "./page-answers.ts";
import { parsePages } from "./pages.ts";
import { DEFAULT_BODY, PROBES } from "./request-fields.ts";
import { parseTrialNvda, parseTrialSpec } from "./trial.ts";
import { factsCommand } from "../fleet-facts/commands.ts";
import { trialClient } from "../fleet-trial-waits/client.ts";
import type { IdleAnswer } from "../fleet-trial-waits/commands.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { statusCommand } from "../fleet-box-status/command.ts";
import { controlPlaneTransport, controlPlaneTransportFor, loadFleetEnv, parseFleetEnv } from "./route.ts";
import type { Transport } from "./route.ts";
import type { Invocation } from "../control-plane-fleet.ts";
import { ALL_AT_ONCE_NEEDS_REASON, REMOTE_EXIT, besideSameBoxRefusal, isReason } from "./remote.ts";
import type { RecapturePayload, SubmitPayload } from "./remote.ts";
import { JOB_ID } from "./store.ts";
import { entryNoun, leftLines, renderView, standingLine } from "./view.ts";
import type { JobView } from "./view.ts";
import type { DiffRow } from "./self-agreement.ts";
import type { BoxRequest, Freeze } from "./types.ts";

// Kept exported from here: the rest of the CLI's users import the route from it.
export { controlPlaneTransport, loadFleetEnv, parseFleetEnv };
export type { Transport };

export const EXIT = { OK: 0, FAILED: 1, USAGE: 2, CANCELLED: 3, TIMEOUT: 124 } as const;

export const factsControlPlaneTransport: Transport = controlPlaneTransportFor("src/fleet-facts/remote.ts");
/** `fleet status` compares the boxes with the manifest of `/root/control`, the tree the sweep runs from and the timers keep on `main`; the service's checkout moves only by its own play. */
export const boxStatusControlPlaneTransport: Transport = controlPlaneTransportFor("src/fleet-box-status/remote.ts", CONTROL_PLANE_CHECKOUT_PATH);

/** `fleet status` reports its own reason before the board's 30 s kill of the client. */
export const STATUS_CALL_TIMEOUT_MS = 25_000;

/** `submit` asks where the job stands this often, for at most this long: the service looks for new jobs every 2 s. */
export const STANDING_EVERY_MS = 2_000;
export const STANDING_FOR_MS = 10_000;

/** Each ssh round trip has its own limit; a call that exceeds it is a failed poll, not a hung command. */
const CALL_TIMEOUT_MS = 60_000;
/** `wait` polls this often: one SSH round trip each, no stream held open. */
export const POLL_MS = 15_000;

type Call = { reached: boolean; code: number | null; stdout: string; stderr: string };

export function call(transport: Transport, args: string[], { input, timeoutMs = CALL_TIMEOUT_MS }: { input?: string; timeoutMs?: number } = {}): Call {
  const { file, args: argv } = transport(args);
  const run = spawnSync(file, argv, { input, encoding: "utf8", timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 });
  // ssh itself ends 255 when it could not connect; a timeout or a missing program has `error` set.
  const reached = run.error === undefined && run.status !== 255 && run.status !== null;
  return { reached, code: run.status, stdout: run.stdout ?? "", stderr: run.error ? `${run.error.message}\n` : run.stderr ?? "" };
}

export type Io = { out: (text: string) => void; err: (text: string) => void };
export type Deps = Io & {
  transport: Transport;
  /** How `fleet facts` reaches the control plane; the facts route when absent. */
  factsTransport?: Transport;
  /** How `fleet status` reaches the control plane; the `/root/control` route when absent. */
  boxStatusTransport?: Transport;
  /** How often `wait` asks the service: one ssh round trip each. */
  pollMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** How long `submit` waits for the job to run before it says where it stands; `STANDING_FOR_MS` when absent. */
  standingForMs?: number;
  readFile: (path: string) => string;
  submitter: () => string;
  /** Asks a page for its address before a job is made (A11-1160). */
  askPage: AskPage;
  /** What `submit` asks of this host's connections, where it serves a page of the job (A11-1241). */
  hostNetwork: HostNetwork;
  /** `fetch` streams a tar from the control plane into `dest`. */
  untar: (source: Invocation, dest: string) => Promise<number>;
};

type Status = { view: JobView } | { unknown: string } | { unreached: string } | { unreadable: string };

function statusOf(deps: Deps, id: string, timeoutMs: number = CALL_TIMEOUT_MS): Status {
  const reply = call(deps.transport, ["status", id], { timeoutMs });
  if (reply.reached && reply.code === REMOTE_EXIT.OK) {
    try { return { view: JSON.parse(reply.stdout) as JobView }; } catch (error) {
      return { unreadable: `the fleet job service answered, but its answer is not whole JSON (${Buffer.byteLength(reply.stdout)} bytes; ${(error as Error).message}): ${reply.stdout.slice(0, 200)}` };
    }
  }
  if (reply.reached && reply.code === REMOTE_EXIT.UNKNOWN_JOB) return { unknown: reply.stderr.trim() || `no job ${id}` };
  return { unreached: reply.stderr.trim() || `the control plane answered ${reply.code}` };
}

/**
 * `fleet job wait`: poll the job until it ends, or until `timeoutMs` has passed. A failed poll is tried again until the deadline; each call is
 * given no more time than the deadline leaves, so the command ends within a second of it. The first poll must reach the service, since a wait
 * on a service that is not there should say so at once and not after the whole timeout.
 */
export async function waitForJob(deps: Deps, id: string, timeoutMs: number): Promise<number> {
  const deadline = deps.now() + timeoutMs;
  let last: JobView | null = null;
  let lastReached: number | null = null;
  let lastError = "";
  for (let first = true; ; first = false) {
    const status = statusOf(deps, id, Math.min(CALL_TIMEOUT_MS, Math.max(1000, deadline - deps.now())));
    if ("unknown" in status) { deps.err(`${status.unknown}\n`); return EXIT.USAGE; }
    if ("unreached" in status || "unreadable" in status) {
      const unreached = "unreached" in status;
      lastError = unreached ? status.unreached : status.unreadable;
      if (first) { deps.err(unreached ? `could not reach the fleet job service: ${lastError}\n` : `${lastError}\n`); return EXIT.USAGE; }
    } else {
      last = status.view;
      lastReached = deps.now();
      const ended = endOf(deps, last);
      if (ended !== null) return ended;
    }
    const left = deadline - deps.now();
    if (left <= 0) break;
    await deps.sleep(Math.min(deps.pollMs, left));
  }
  deps.err(`TIMED OUT after ${formatDuration(timeoutMs)} waiting for ${id}; the job goes on in the service\n`);
  if (last) {
    for (const line of renderView(last)) deps.err(`${line}\n`);
    for (const line of leftLines(last, deps.now())) deps.err(`${line}\n`);
  }
  deps.err(lastReached === null ? `the service was never reached (${lastError})\n`
    : `the service was last reached at ${new Date(lastReached).toISOString()}${lastError ? `; the polls since failed: ${lastError}` : ""}\n`);
  return EXIT.TIMEOUT;
}

/** The exit code of a job that has ended, with what it says; null while it has not. */
function endOf(deps: Deps, view: JobView): number | null {
  if (view.state === "done") {
    deps.out(`${view.id} done: ${view.done - view.failed - view.skipped} ${entryNoun(view)}, ${view.failed} failed${view.skipped ? `, ${view.skipped} skipped` : ""}\nresults: ${view.results.location}  (${view.results.fetch})\n`);
    // A job that ran short is done all the same, so what it ran without is said where the caller reads the end of it.
    for (const { box, reason } of view.dropped) deps.out(`dropped ${box}: ${reason}\n`);
    return EXIT.OK;
  }
  if (view.state === "failed") {
    deps.err(`${view.id} FAILED: ${view.reason ?? "no reason was recorded"}\n`);
    for (const line of renderView(view)) deps.err(`${line}\n`);
    return EXIT.FAILED;
  }
  if (view.state === "cancelled") {
    deps.err(`${view.id} was cancelled${view.reason ? `: ${view.reason}` : ""}; ${view.done} of ${view.total} ${entryNoun(view)} had ended\n`);
    return EXIT.CANCELLED;
  }
  return null;
}

export function parseBoxes(text: string): BoxRequest | { refusal: string } {
  if (text === "ready") return { kind: "ready" };
  if (/^[0-9]+$/.test(text)) return Number(text) >= 1 ? { kind: "count", count: Number(text) } : { refusal: "--boxes 0 asks for no box" };
  const names = text.split(",").map((n) => n.trim()).filter(Boolean);
  return names.length ? { kind: "named", names } : { refusal: "--boxes is a number of boxes, `ready`, or box names separated by commas" };
}

function pagesOf(inputs: string[], readFile: (path: string) => string): { pages: string[] } | { refusal: string } {
  const pages = new Set<string>();
  for (const input of inputs) {
    const text = /^https?:\/\//.test(input) ? input : (() => { try { return readFile(input); } catch (cause) { return { error: (cause as Error).message }; } })();
    if (typeof text !== "string") return { refusal: `--pages ${input}: ${text.error}` };
    const parsed = parsePages(text);
    if ("refusal" in parsed) return { refusal: `--pages ${input}: ${parsed.refusal}` };
    for (const page of parsed.pages) pages.add(page);
  }
  return pages.size ? { pages: [...pages] } : { refusal: "no pages were named: give --pages <file> or URLs" };
}

/** The numbers a submit takes: `--passes` (default 1) and `--steps`, each a whole number. */
function numbersOf(values: { passes?: string; steps?: string }): { passes: number; steps: number } | { refusal: string } {
  const passes = values.passes === undefined ? 1 : Number(values.passes);
  const steps = values.steps === undefined ? DEFAULT_BODY.steps : Number(values.steps);
  if (!Number.isInteger(passes)) return { refusal: "--passes is a whole number" };
  if (!Number.isInteger(steps) || steps < 1) return { refusal: "--steps is a whole number, at least 1" };
  return { passes, steps };
}

/** `--probe tables,typing` as the worker's own flags, or the refusal naming the probe that is not one. */
function probeFlags(probe: string | undefined): Record<string, true> | { refusal: string } {
  const probes = (probe ?? "").split(",").filter(Boolean);
  const unknown = probes.find((name) => !(name in PROBES));
  if (unknown) return { refusal: `--probe is any of ${Object.keys(PROBES).join(", ")}: ${unknown} is not one` };
  return Object.fromEntries(probes.map((name) => [PROBES[name]!, true as const]));
}

/** The two JSON files a submit may name: more of the worker's body, and a freeze reference. */
function jsonFiles(values: { "body-json"?: string; freeze?: string }, readFile: (path: string) => string): { extra: Record<string, unknown>; freeze: Freeze | null } | { refusal: string } {
  try {
    return {
      extra: values["body-json"] ? JSON.parse(readFile(values["body-json"])) as Record<string, unknown> : {},
      freeze: values.freeze ? JSON.parse(readFile(values.freeze)) as Freeze : null,
    };
  } catch (cause) { return { refusal: `a file could not be read as JSON: ${(cause as Error).message}` }; }
}

const refused = <T extends object>(value: T | { refusal: string }): value is { refusal: string } => "refusal" in value;

/** What a job of cases takes from its cases file, so each of these beside `--cases` would be a second place for a body to come from. */
const CASE_CONFLICTS = ["pages", "passes", "steps", "probe", "body-json", "trial", "trial-nvda"] as const;

/** `--every-box` and `--all-at-once` as the fields a submit sends: none without the flag. */
const boxFields = (values: { "every-box"?: unknown; "all-at-once"?: unknown }): { everyBox?: true; allAtOnce?: true; allAtOnceReason?: string } =>
  ({ ...(values["every-box"] ? { everyBox: true as const } : {}), ...(values["all-at-once"] ? { allAtOnce: true as const, allAtOnceReason: values["all-at-once"] as string } : {}) });

/** Asked before `parseArgs`, whose own error for a missing value does not name `--same-box-as`, and which would take a page URL for the reason. */
function lacksReason(args: string[]): boolean {
  return args.some((arg, i) => (arg === "--all-at-once" && !isReason(args[i + 1])) || (arg.startsWith("--all-at-once=") && !isReason(arg.slice("--all-at-once=".length))));
}

/** What `--same-box-as` cannot stand beside, checked here too: `--boxes` and the rest would be parsed into fields the control plane never sees. */
const BESIDE_SAME_BOX = ["boxes", "cases", "all-at-once", "every-box", "each-box", "idle-before"] as const;

/** Why `--boxes` or `--same-box-as` is wrong or missing, or null. */
function boxOptionRefusal(values: Record<string, string | string[] | boolean | undefined>): string | null {
  if (values["same-box-as"] === undefined) return values.boxes ? null : "--boxes is required: a number of boxes, `ready`, or box names separated by commas";
  const beside = BESIDE_SAME_BOX.find((flag) => values[flag] !== undefined);
  return beside ? besideSameBoxRefusal(`--${beside}`) : null;
}

type SubmitOptions = { idleBefore?: number; eachBox?: true };

/** `--idle-before` and `--each-box` as the fields a submit sends for them, or the refusal. */
function submitOptionsOf(values: Record<string, string | string[] | boolean | undefined>): SubmitOptions | { refusal: string } {
  const eachBox = values["each-box"] ? { eachBox: true as const } : {};
  const beside = values["each-box"] ? ["passes", "cases"].find((flag) => values[flag] !== undefined) : undefined;
  if (beside) return { refusal: `--each-box cannot be used with --${beside}: ${beside === "passes" ? "the boxes are the passes" : "a group of cases is held to one box"}` };
  const text = values["idle-before"] as string | undefined;
  if (text === undefined) return eachBox;
  const minutes = /^[0-9]+$/.test(text) ? Number(text) : NaN;
  const why = idleRefusal(minutes);
  return why ? { refusal: why } : { idleBefore: minutes, ...eachBox };
}

function casesPayload(values: Record<string, string | string[] | boolean | undefined>, positionals: string[], options: SubmitOptions, deps: Deps): SubmitPayload | { refusal: string } {
  const conflict = CASE_CONFLICTS.find((flag) => values[flag] !== undefined) ?? (positionals.length ? "a page URL" : undefined);
  if (conflict) return { refusal: `--cases cannot be used with ${conflict === "a page URL" ? conflict : `--${conflict}`}: a job's bodies come from one place, the cases file` };
  const boxes = parseBoxes(values.boxes as string);
  let text: string;
  try { text = deps.readFile(values.cases as string); } catch (cause) { return { refusal: `--cases ${values.cases}: ${(cause as Error).message}` }; }
  const parsed = parseCasesFile(text);
  const files = jsonFiles({ freeze: values.freeze as string | undefined }, deps.readFile);
  for (const step of [boxes, parsed, files]) if (refused(step)) return step;
  const { cases, groups } = parsed as Exclude<typeof parsed, { refusal: string }>;
  return { label: values.label as string, pages: [], boxes: boxes as BoxRequest, passes: 1, body: {}, freeze: (files as { freeze: Freeze | null }).freeze, submittedBy: deps.submitter(), cases, groups, ...boxFields(values), ...options };
}

/**
 * `--trial nvda-worker@0.19.0` and `--trial-nvda <version>`: the fields a submit sends for them, none for a job without a trial, or the refusal. `--boxes` may be
 * names, a count or `ready` (A11-731): a trial job's pool is the boxes that carry the release.
 */
function trialFieldsOf({ trial, nvda, boxes }: { trial: string | undefined; nvda: string | undefined; boxes: string }): { trialSpec?: string; trialNvda?: string } | { refusal: string } {
  if (trial === undefined) return nvda === undefined ? {} : { refusal: "--trial-nvda is only for a --trial" };
  const parsed = parseTrialSpec(trial);
  if ("refusal" in parsed) return parsed;
  const named = nvda === undefined ? null : parseTrialNvda(nvda);
  if (named && "refusal" in named) return named;
  const asked = parseBoxes(boxes);
  return "refusal" in asked ? asked : { trialSpec: trial, ...(nvda === undefined ? {} : { trialNvda: nvda }) };
}

function submitPayload(args: string[], deps: Deps): SubmitPayload | { refusal: string } {
  if (lacksReason(args)) return { refusal: ALL_AT_ONCE_NEEDS_REASON };
  const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: {
    pages: { type: "string", multiple: true }, boxes: { type: "string" }, passes: { type: "string" }, steps: { type: "string" }, probe: { type: "string" },
    "body-json": { type: "string" }, freeze: { type: "string" }, label: { type: "string" }, cases: { type: "string" }, trial: { type: "string" }, "trial-nvda": { type: "string" }, "every-box": { type: "boolean" }, "idle-before": { type: "string" }, "each-box": { type: "boolean" }, "allow-unreachable": { type: "boolean" }, "all-at-once": { type: "string" }, "same-box-as": { type: "string" } } });
  if (!values.label) return { refusal: "--label is required: the ticket key" };
  const boxOption = boxOptionRefusal(values);
  if (boxOption) return { refusal: boxOption };
  if (values["all-at-once"] && values.boxes === "ready") return { refusal: "--all-at-once is for a number of boxes or box names: `ready` names no number to wait for" };
  const options = submitOptionsOf(values);
  if ("refusal" in options) return options;
  if (values.cases !== undefined) return casesPayload(values, positionals, options, deps);
  const source = values["same-box-as"];
  // A follower's boxes are its source's, filled in by the control plane: `ready` stands in here, and `whereOf` leaves it out.
  const asked = values.boxes ?? "ready";
  const trial = trialFieldsOf({ trial: values.trial, nvda: values["trial-nvda"], boxes: asked });
  if ("refusal" in trial) return trial;
  const boxes = parseBoxes(asked);
  const pages = pagesOf([...(values.pages ?? []), ...positionals], deps.readFile);
  const numbers = numbersOf(values);
  const probes = probeFlags(values.probe);
  const files = jsonFiles(values, deps.readFile);
  for (const step of [boxes, pages, numbers, probes, files]) if (refused(step)) return step;
  const { passes, steps } = numbers as { passes: number; steps: number };
  const { extra, freeze } = files as { extra: Record<string, unknown>; freeze: Freeze | null };
  const body = { ...DEFAULT_BODY, steps, ...probes as Record<string, true>, ...extra };
  const where = whereOf(source, boxes as BoxRequest, { passes, asked: values.passes !== undefined });
  return { label: values.label, pages: (pages as { pages: string[] }).pages, ...where, body, freeze, submittedBy: deps.submitter(), ...trial, ...boxFields(values), ...options } as SubmitPayload;
}

/** A follower has no boxes of its own, and its passes are the source's unless it says: the control plane fills both. */
function whereOf(source: string | undefined, boxes: BoxRequest, { passes, asked }: { passes: number; asked: boolean }) {
  if (source === undefined) return { boxes, passes };
  return { sameBoxAs: source, ...(asked ? { passes } : {}) };
}

/** What a submit asked for, in words. */
function submittedWhat({ cases, pages, passes, eachBox, idleBefore, sameBoxAs }: SubmitPayload): string {
  if (sameBoxAs !== undefined) return `${pages.length} pages on the same boxes as ${sameBoxAs}`;
  const count = cases ? `${cases.length} ${cases.length === 1 ? "case" : "cases"}` : `${pages.length} pages ${eachBox ? "on each box" : `x ${passes} ${passes === 1 ? "pass" : "passes"}`}`;
  return idleBefore === undefined ? count : `${count} after ${idleBefore} min idle`;
}

/**
 * Where the job just submitted stands, asked until it runs (or has ended) or the time is up: a single look straight after the submit would nearly always
 * say `queued`. It never changes the exit code, since the job was accepted.
 */
async function standingOf(deps: Deps, id: string): Promise<string> {
  const deadline = deps.now() + (deps.standingForMs ?? STANDING_FOR_MS);
  for (;;) {
    const status = statusOf(deps, id, Math.max(1000, deadline - deps.now()));
    const left = deadline - deps.now();
    const settled = "view" in status && status.view.state !== "queued";
    if (settled || left <= 0) return lineOf(status, id);
    await deps.sleep(Math.min(STANDING_EVERY_MS, left));
  }
}

function lineOf(status: Status, id: string): string {
  if ("view" in status && status.view.holding) return standingLine(status.view);
  const why = "view" in status ? "the service is older than this command" : "unknown" in status ? status.unknown : "unreached" in status ? status.unreached : status.unreadable;
  return `submitted, but its state could not be read: ${why}; ask with fleet job status ${id}`;
}

/** Every address a submit would capture, once each: its pages, or its cases' own. */
const pagesAsked = ({ pages, cases }: SubmitPayload): string[] => [...new Set(cases ? cases.map((one) => one.url) : pages)];

async function submitJob(args: string[], deps: Deps): Promise<number> {
  let payload;
  try { payload = submitPayload(args, deps); } catch (cause) { deps.err(`${(cause as Error).message}\n`); return EXIT.USAGE; }
  if ("refusal" in payload) { deps.err(`${payload.refusal}\n`); return EXIT.USAGE; }
  const unanswered = args.includes("--allow-unreachable") ? null : await pagesRefusal(pagesAsked(payload), deps.askPage);
  if (unanswered) { deps.err(`${unanswered}\n`); return EXIT.USAGE; }
  const losing = await hostNetworkRefusal(pagesAsked(payload), deps.hostNetwork, deps.now);
  if (losing) { deps.err(`${losing}\n`); return EXIT.USAGE; }
  const reply = call(deps.transport, ["submit"], { input: JSON.stringify(payload) });
  if (!reply.reached || reply.code !== REMOTE_EXIT.OK) {
    deps.err(`${failureOf(reply)}\n`);
    return EXIT.USAGE;
  }
  const { id } = JSON.parse(reply.stdout) as { id: string };
  deps.out(`${id}\n`);
  deps.err(reply.stderr);
  deps.err(`submitted ${submittedWhat(payload)} as ${id}; follow it with: fleet job wait ${id} --timeout 30m\n`);
  deps.err(`${await standingOf(deps, id)}\n`);
  return EXIT.OK;
}

/** `fleet job recapture <id> --cases a,b --label key`: a new job of those cases of a done job, each on the box its group was captured on. */
function recaptureJob(id: string, options: JobOptions, deps: Deps): number {
  if (!options.label) { deps.err("--label is required: the ticket key\n"); return EXIT.USAGE; }
  const cases = (options.cases ?? "").split(",").map((c) => c.trim()).filter(Boolean);
  if (!cases.length) { deps.err("fleet job recapture needs --cases <case id,case id,...>\n"); return EXIT.USAGE; }
  const payload: RecapturePayload = { source: id, cases, label: options.label, submittedBy: deps.submitter() };
  const reply = call(deps.transport, ["recapture"], { input: JSON.stringify(payload) });
  if (!reply.reached || reply.code !== REMOTE_EXIT.OK) { deps.err(`${failureOf(reply)}\n`); return EXIT.USAGE; }
  const { id: newId } = JSON.parse(reply.stdout) as { id: string };
  deps.out(`${newId}\n`);
  deps.err(reply.stderr);
  deps.err(`re-capturing ${cases.length} ${cases.length === 1 ? "case" : "cases"} of ${id} as ${newId}; follow it with: fleet job wait ${newId} --timeout 30m\n`);
  return EXIT.OK;
}

const needId = (positionals: string[], deps: Deps, what: string): string | null => {
  const [id, ...extra] = positionals;
  if (!id || extra.length || !JOB_ID.test(id)) { deps.err(`${what} takes one job ID (fj-<time>-<hex>)\n`); return null; }
  return id;
};

type JobOptions = { json?: boolean; timeout?: string; label?: string; state?: string; limit?: string; to?: string; cases?: string; page?: string; dir?: string; "without-page"?: string[] };

/** A reply that did not come back whole: the words it carried, or what the control plane answered. */
const failureOf = (reply: Call): string => reply.stderr.trim() || `the control plane answered ${reply.code}`;

function listJobs(options: JobOptions, deps: Deps): number {
  const remoteArgs = ["list", ...(options.label ? ["--label", options.label] : []), ...(options.state ? ["--state", options.state] : []), ...(options.limit ? ["--limit", options.limit] : [])];
  const reply = call(deps.transport, remoteArgs);
  if (!reply.reached || reply.code !== REMOTE_EXIT.OK) { deps.err(`${failureOf(reply)}\n`); return EXIT.USAGE; }
  const rows = JSON.parse(reply.stdout) as Pick<JobView, "id" | "label" | "state" | "submittedAt" | "total" | "done" | "failed">[];
  if (options.json) deps.out(`${JSON.stringify(rows)}\n`);
  else if (!rows.length) deps.out("no jobs\n");
  else for (const r of rows) deps.out(`${r.id}  ${r.state.padEnd(9)} ${r.label.padEnd(12)} ${r.done}/${r.total}${r.failed ? ` (${r.failed} failed)` : ""}  ${r.submittedAt}\n`);
  // What the control plane says of idle boxes.
  deps.err(reply.stderr);
  return EXIT.OK;
}

type IdleTrials = { idleTrials?: { box: string; holder: string; idleSince: string }[]; idleTrialsUnread?: string };

/**
 * The idle trial boxes a queued job could have, as `fleet trial idle` works them out (A11-1159). Nothing for a job that is not starved, or from a control plane
 * that is older than `starved`; a reading that failed is said, never taken as none.
 */
function idleTrialsFor(id: string, deps: Deps): IdleTrials {
  const reply = call(deps.transport, ["trial-idle"]);
  if (!reply.reached || reply.code !== REMOTE_EXIT.OK) return { idleTrialsUnread: failureOf(reply) };
  try {
    const { unread, starved } = JSON.parse(reply.stdout) as Partial<IdleAnswer>;
    if (unread) return { idleTrialsUnread: unread };
    const row = starved?.find((job) => job.id === id);
    return row ? { idleTrials: row.boxes } : {};
  } catch (error) {
    return { idleTrialsUnread: `fleet trial idle did not answer JSON (${(error as Error).message})` };
  }
}

/** One line for each holder of the boxes, or one that says why they cannot be told. */
function idleTrialLines({ idleTrials = [], idleTrialsUnread }: IdleTrials, now: number): string[] {
  if (idleTrialsUnread !== undefined) return [`idle trial boxes cannot be told: ${idleTrialsUnread.trim().split("\n")[0]}`];
  return [...new Set(idleTrials.map(({ holder }) => holder))].map((holder) => {
    const held = idleTrials.filter((entry) => entry.holder === holder);
    const minutes = held.map(({ idleSince }) => Math.max(0, Math.floor((now - Date.parse(idleSince)) / 60_000)));
    const [low, high] = [Math.min(...minutes), Math.max(...minutes)];
    const idle = low === high ? `${low}` : `${low} to ${high}`;
    return `idle on a trial, so not for this job: ${held.map(({ box }) => box).join(", ")} (${holder}, idle ${idle} min); only ${holder} puts ${held.length === 1 ? "it" : "them"} back`;
  });
}

function showStatus(id: string, options: JobOptions, deps: Deps): number {
  const status = statusOf(deps, id);
  if ("unknown" in status) { deps.err(`${status.unknown}\n`); return EXIT.USAGE; }
  if ("unreached" in status) { deps.err(`could not reach the fleet job service: ${status.unreached}\n`); return EXIT.USAGE; }
  if ("unreadable" in status) { deps.err(`${status.unreadable}\n`); return EXIT.USAGE; }
  const { view } = status;
  // A queued job with no place in the lease queue (cancel requested, not yet in line) waits for no box, so none is named for it.
  const trials = view.state === "queued" && view.queue !== null ? idleTrialsFor(id, deps) : {};
  if (options.json) deps.out(`${JSON.stringify(Object.keys(trials).length ? { ...view, queue: { ...view.queue, ...trials } } : view)}\n`);
  else deps.out(`${[...renderView(view), ...idleTrialLines(trials, deps.now())].join("\n")}\n`);
  return EXIT.OK;
}

function waitFor(id: string, options: JobOptions, deps: Deps): Promise<number> | number {
  if (!options.timeout) { deps.err(`fleet job wait needs --timeout <duration> (90s, 30m, 2h, at most ${formatDuration(MAX_WAIT_MS)}): there is no wait without a limit\n`); return EXIT.USAGE; }
  const timeout = parseDuration(options.timeout);
  if ("refusal" in timeout) { deps.err(`${timeout.refusal}\n`); return EXIT.USAGE; }
  return waitForJob(deps, id, timeout.ms);
}

type PageDiff = { page: string; channels: Record<string, { agreed: number; units: number; rows: DiffRow[]; incomplete?: boolean; unreached?: { pass: number; rows: string[] } }> };
type DiffList = { pagesCompared: number; notCompared: { page: string; reason: string }[]; differing: { page: string; differing: number; incomplete?: string[]; channels: Record<string, number> }[]; incomplete?: { page: string; channels: string[] }[] };

const COLUMN = 48;
const cell = (text: string | null): string => (text === null ? "(none)" : text).padEnd(COLUMN);

const incompleteNote = (channels: string[] | undefined): string => channels?.length ? ` (incomplete: ${channels.join(", ")})` : "";

/** The pages that differ, worst first, then the pages with an incomplete channel that do not differ otherwise. */
function printDiffList(id: string, list: DiffList, deps: Deps): void {
  deps.out(`${list.pagesCompared} pages compared, ${list.differing.length} differ${list.notCompared.length ? `, ${list.notCompared.length} not compared` : ""}\n`);
  for (const p of list.differing) deps.out(`  ${p.differing}  ${p.page}  (${Object.entries(p.channels).map(([c, n]) => `${c} ${n}`).join(", ")})${incompleteNote(p.incomplete)}\n`);
  for (const p of list.incomplete ?? []) if (!list.differing.some((d) => d.page === p.page)) deps.out(`  incomplete  ${p.page}${incompleteNote(p.channels)}\n`);
  if (list.differing.length) deps.out(`fleet job diff ${id} --page <url> shows one page's items side by side\n`);
}

/** One page's differing rows per channel, pass 1 beside pass 2. */
function printPageDiff(page: PageDiff, deps: Deps): void {
  deps.out(`${page.page}\n`);
  for (const [channel, c] of Object.entries(page.channels)) {
    if (c.unreached?.rows.length) deps.out(`${channel} unreached (only pass ${c.unreached.pass} has them, not compared): ${c.unreached.rows.length}\n${c.unreached.rows.map((row) => `  ${row}\n`).join("")}`);
    if (!c.rows.length) continue;
    deps.out(`${channel}${c.incomplete ? " (incomplete: compared over the rows both passes reached)" : ""}: ${c.agreed} of ${c.units} agree\n  ${"pass 1".padEnd(COLUMN)} | ${"pass 2".padEnd(COLUMN)} | cause\n`);
    for (const row of c.rows) deps.out(`  ${cell(row.pass1)} | ${cell(row.pass2)} | ${row.cause}\n`);
  }
}

/** `fleet job diff <id> [--page <url>]`: one page's differing items side by side, or the pages that differ, worst first. Read-only. */
function diffJob(id: string, options: JobOptions, deps: Deps): number {
  const reply = call(deps.transport, ["diff", id, ...(options.page !== undefined ? ["--page", options.page] : [])]);
  if (!reply.reached || reply.code !== REMOTE_EXIT.OK) { deps.err(`${failureOf(reply)}\n`); return EXIT.USAGE; }
  if (options.json) deps.out(reply.stdout);
  else if (options.page === undefined) printDiffList(id, JSON.parse(reply.stdout) as DiffList, deps);
  else printPageDiff(JSON.parse(reply.stdout) as PageDiff, deps);
  return EXIT.OK;
}

function cancelJob(id: string, deps: Deps): number {
  const reply = call(deps.transport, ["cancel", id]);
  if (!reply.reached || reply.code !== REMOTE_EXIT.OK) {
    deps.err(`${failureOf(reply)}\n`);
    return reply.code === REMOTE_EXIT.ALREADY_ENDED ? EXIT.FAILED : EXIT.USAGE;
  }
  deps.out(`cancel requested for ${id}: the service stops sending it pages; a capture already on a box ends and is kept\n`);
  return EXIT.OK;
}

async function fetchResults(id: string, options: JobOptions, deps: Deps): Promise<number> {
  if (!options.to) { deps.err("fleet job fetch needs --to <dir>\n"); return EXIT.USAGE; }
  const dest = join(resolve(options.to), id);
  mkdirSync(dest, { recursive: true });
  const code = await deps.untar(deps.transport(["tar", id]), dest);
  if (code !== 0) { deps.err(`fetch failed (${code}): no results were copied for ${id}\n`); return EXIT.USAGE; }
  deps.out(`${dest}  (${readdirSync(dest).length} files)\n`);
  return EXIT.OK;
}

/** `fleet job agreement --dir <dir>`: the report recomputed from a fetched job. Reaches no service. */
function agreementOf(options: JobOptions, deps: Deps): number {
  if (options.page !== undefined || options.to !== undefined) { deps.err("fleet job agreement takes only --dir, --without-page and --json\n"); return EXIT.USAGE; }
  if (options.dir === undefined) { deps.err("fleet job agreement needs --dir <fetched job dir> (fleet job fetch <id> --to <dir> writes <dir>/<id>)\n"); return EXIT.USAGE; }
  try {
    const report = agreementOfFetch({ dir: options.dir, withoutPages: options["without-page"] });
    deps.out(options.json ? `${JSON.stringify(report, null, 2)}\n` : `${agreementLines(report).join("\n")}\n`);
    return EXIT.OK;
  } catch (error) {
    if (!(error instanceof AgreementUsageError)) throw error;
    deps.err(`${error.message}\n`);
    return EXIT.USAGE;
  }
}

type LeaseListing = {
  at: string;
  leases: { holder: string; kind: string; boxes: string[]; label: string; takenAt: number; expiresAt: number; expectedEnd: number | null }[];
  queue: { holder: string; kind: string; label: string; place: number; of: number; estimatedStart: string | null; estimateReason: string | null; waitingOn: string[] }[];
};

const clock = (ms: number | null): string => ms === null ? "unknown" : new Date(ms).toISOString();

/** `fleet lease list`: who holds which boxes, and who waits, in the order they are served. Read-only. */
function listLeases(args: string[], deps: Deps): number {
  const { values } = parseArgs({ args, strict: true, options: { json: { type: "boolean" } } });
  const reply = call(deps.transport, ["lease-list"]);
  if (!reply.reached || reply.code !== REMOTE_EXIT.OK) { deps.err(`${failureOf(reply)}\n`); return EXIT.USAGE; }
  if (values.json) { deps.out(reply.stdout); return EXIT.OK; }
  const listing = JSON.parse(reply.stdout) as LeaseListing;
  deps.out(`leases at ${listing.at}\n`);
  if (!listing.leases.length) deps.out("  none held\n");
  for (const l of listing.leases) deps.out(`  ${l.boxes.join(",")}  ${l.kind}  ${l.holder}  ${l.label}  expected end ${clock(l.expectedEnd)}  lapses ${clock(l.expiresAt)}\n`);
  deps.out("queue\n");
  if (!listing.queue.length) deps.out("  empty\n");
  for (const w of listing.queue) {
    deps.out(`  ${w.place} of ${w.of}  ${w.kind}  ${w.holder}  ${w.label}  estimated start ${w.estimatedStart ?? `unknown (${w.estimateReason})`}${w.waitingOn.length ? `  waiting on ${w.waitingOn.join(", ")}` : ""}\n`);
  }
  return EXIT.OK;
}

/** The refusal for an option that belongs to another subcommand, or null. */
function strayOption(sub: string | undefined, values: JobOptions): string | null {
  if (values.dir !== undefined || values["without-page"] !== undefined) return `--dir and --without-page are for fleet job agreement; fleet job ${sub} does not take them`;
  if (values.page !== undefined && sub !== "diff") return `--page is for fleet job diff; fleet job ${sub} does not take it`;
  if (values.cases !== undefined && sub !== "recapture") return `--cases is for fleet job recapture; fleet job ${sub} does not take it`;
  return null;
}

async function job(sub: string | undefined, args: string[], deps: Deps): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: {
    json: { type: "boolean" }, timeout: { type: "string" }, label: { type: "string" }, state: { type: "string" }, limit: { type: "string" }, to: { type: "string" }, cases: { type: "string" }, page: { type: "string" }, dir: { type: "string" }, "without-page": { type: "string", multiple: true } } });
  if (sub === "agreement") return agreementOf(values, deps);
  const stray = strayOption(sub, values);
  if (stray) { deps.err(`${stray}\n`); return EXIT.USAGE; }
  if (sub === "list") return listJobs(values, deps);
  const id = needId(positionals, deps, `fleet job ${sub}`);
  if (id === null) return EXIT.USAGE;
  if (sub === "status") return showStatus(id, values, deps);
  if (sub === "diff") return diffJob(id, values, deps);
  if (sub === "wait") return waitFor(id, values, deps);
  if (sub === "cancel") return cancelJob(id, deps);
  if (sub === "recapture") return recaptureJob(id, values, deps);
  if (sub === "fetch") return fetchResults(id, values, deps);
  deps.err("usage: fleet job status|diff|wait|cancel|recapture|list|fetch|agreement ...\n");
  return EXIT.USAGE;
}

export async function main(argv: string[], deps: Deps): Promise<number> {
  try {
    // `pnpm run fleet -- job wait ...` hands the script its `--` as well; no command begins with one.
    const [group, sub, ...rest] = argv[0] === "--" ? argv.slice(1) : argv;
    if (group === "capture" && sub === "submit") return await submitJob(rest, deps);
    if (group === "job") return await job(sub, rest, deps);
    if (group === "lease" && sub === "list") return listLeases(rest, deps);
    if (group === "trial") return trialClient(sub, rest, { call: (args) => call(deps.transport, args), out: deps.out, err: deps.err, now: deps.now });
    if (group === "status") {
      const transport = deps.boxStatusTransport ?? boxStatusControlPlaneTransport;
      return statusCommand(sub === undefined ? [] : [sub, ...rest], { call: () => call(transport, [], { timeoutMs: STATUS_CALL_TIMEOUT_MS }), out: deps.out, err: deps.err });
    }
    if (group === "facts") {
      const transport = deps.factsTransport ?? factsControlPlaneTransport;
      return factsCommand(sub, rest, { call: (args, options) => call(transport, args, options), out: deps.out, err: deps.err, submitter: deps.submitter });
    }
  } catch (error) {
    deps.err(`${(error as Error).message}\n`);
    return EXIT.USAGE;
  }
  deps.err("usage: fleet capture submit ... | fleet job status|diff|wait|cancel|recapture|list|fetch|agreement ... | fleet lease list | fleet facts submit|show ... | fleet trial wait|told|keep|idle|notices ... | fleet status [--json]  (see the header of src/fleet-jobs/cli.ts)\n" +
    "  --same-box-as <job>   to compare two jobs: each page and pass on the box that read it there; no box waits for another\n" +
    "  --all-at-once \"<why>\" only when the proof is about the whole set of boxes: the job starts when every box is free\n");
  return EXIT.USAGE;
}

/** The real `fetch`: the remote `tar` stream into a local `tar -x`, never held whole in memory. */
export async function untarFrom(source: Invocation, dest: string): Promise<number> {
  const reader = spawn(source.file, source.args, { stdio: ["ignore", "pipe", "inherit"] });
  const writer = spawn("tar", ["-x", "-C", dest], { stdio: ["pipe", "inherit", "inherit"] });
  reader.stdout.pipe(writer.stdin);
  const ended = (child: typeof reader | typeof writer) => new Promise<number>((resolveCode) => {
    child.on("error", () => resolveCode(1));
    child.on("close", (code) => resolveCode(code ?? 1));
  });
  const codes = await Promise.all([ended(reader), ended(writer)]);
  return codes.find((code) => code !== 0) ?? 0;
}

export const realDeps = (): Deps => ({
  out: (text) => { process.stdout.write(text); },
  err: (text) => { process.stderr.write(text); },
  transport: controlPlaneTransport,
  factsTransport: factsControlPlaneTransport,
  boxStatusTransport: boxStatusControlPlaneTransport,
  pollMs: POLL_MS,
  now: Date.now,
  sleep: (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  readFile: (path) => readFileSync(path, "utf8"),
  submitter: () => `${userInfo().username}@${hostname()}`,
  askPage: (url) => askPage(url),
  hostNetwork: realHostNetwork(),
  untar: untarFrom,
});

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  loadFleetEnv();
  await exitWhenFlushed(await main(process.argv.slice(2), realDeps()));
}
