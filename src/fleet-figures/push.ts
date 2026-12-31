/**
 * SENDS THE FLEET'S FIGURES AND ERRORS TO THE MONITORING (A11-1061), from the agents host, once a minute by a user timer.
 *
 *     node src/fleet-figures/push.ts            # read, send, record
 *     node src/fleet-figures/push.ts --print    # read and print; nothing is sent and nothing written
 *
 * WHY HERE AND NOT IN THE JOB SERVICE: `tickets.monitoring.metrics` in the host file is a loopback address on the agents host, a tunnel to the store. The
 * service runs on the control plane and cannot reach it, so this asks the control plane over the ssh route the `fleet` command uses, and nothing about the
 * monitoring can delay a job. EVERY STEP HAS AN END; a failure exits 1 with one line that names the step, and the next minute tries again.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readCheckedState, userStatePath } from "../checkout-follow/state.ts";
import { controlPlaneTransport, loadFleetEnv } from "../fleet-jobs/route.ts";
import type { Transport } from "../fleet-jobs/route.ts";
import { writeJsonAtomic } from "../fleet-jobs/store.ts";
import { LOOKBACK_MS } from "./errors.ts";
import type { ErrorLine } from "./errors.ts";
import { copyFigures, IDLE_WHILE_WAITING } from "./figures.ts";
import type { Sample } from "./figures.ts";
import { loadOutbox, saveOutbox, takeIn, timeIdle } from "./outbox.ts";
import type { Outbox } from "./outbox.ts";
import { REMOTE_WRITE_HEADERS, remoteWriteBody } from "./remote-write.ts";

export const READ_TIMEOUT_MS = 25_000;
export const SEND_TIMEOUT_MS = 10_000;
/** The door this host's own Vector sends its journal to. */
export const LOG_DOOR = "http://127.0.0.1:9428";
const LOG_PATH = "/insert/jsonline?_stream_fields=host,unit&_msg_field=message&_time_field=timestamp";
/** Each read asks again for this much before the last good one: a record can be written a while after the time it names. */
const OVERLAP_MS = 3_600_000;
/** The sources a later read can no longer ask for once `since` has moved past them. */
const HOLD_SOURCES = ["jobs", "plays", "box_watch"];

export type FiguresAnswer = { at: string; samples: Sample[] };
export type ErrorsAnswer = { at: string; errors: ErrorLine[]; unread: string[] };

export type PushDeps = {
  /** `tickets.monitoring.metrics`, or null when none is set. */
  metrics: () => string | null;
  logDoor?: string;
  transport?: Transport;
  outboxPath: string;
  recordPath: string;
  /** The state file of this host's `fleet` command updater: the one copy the control machine cannot read. */
  cliStatePath: string;
  now?: () => number;
  log?: (line: string) => void;
  readTimeoutMs?: number;
  sendTimeoutMs?: number;
};

/** Only the one setting of the host file is read, and no other part of it is kept or printed. */
export function metricsAddress(hostFile: string): string | null {
  const parsed = JSON.parse(readFileSync(hostFile, "utf8")) as { tickets?: { monitoring?: { metrics?: unknown } } };
  const address = parsed.tickets?.monitoring?.metrics;
  return typeof address === "string" && address ? address.replace(/\/+$/, "") : null;
}

/** One remote command's JSON answer, or a rejection: the ssh process is killed at its limit. */
function ask<T>(transport: Transport, args: string[], timeoutMs: number): Promise<T> {
  const { file, args: argv } = transport(args);
  return new Promise((resolve, reject) => {
    const child = spawn(file, argv, { stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs, killSignal: "SIGKILL" });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code !== 0) return reject(new Error(signal ? `no answer in ${timeoutMs / 1000}s` : err.trim().split("\n").pop() || `exit ${code}`));
      try { resolve(JSON.parse(out) as T); } catch { reject(new Error("the answer was not JSON")); }
    });
  });
}

async function send(url: string, body: Buffer | string, headers: Record<string, string>, timeoutMs: number): Promise<number> {
  const response = await fetch(url, { method: "POST", headers, body: typeof body === "string" ? body : new Uint8Array(body), signal: AbortSignal.timeout(timeoutMs) });
  await response.arrayBuffer();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.status;
}

const told = (value: string | null | undefined): string => (value === null ? "none" : value ?? "unknown");

/** The faulting module, or why there is none to name: no dump, or one that could not be read (A11-1183). */
function faultingModule({ dump, module }: ErrorLine): string {
  if (dump === "none") return "no-dump";
  return dump === "unreadable" ? dump : told(module);
}

/** How a crashed browser ended. `none` is a worker that had no value to give, `unknown` one too old to say (A11-1151, A11-1183). */
function browserExit(line: ErrorLine): string {
  const { kind, exitCode, during, moduleVersion, offset, exceptionCode } = line;
  if (kind !== "browser-crashed") return "";
  const fault = `module=${faultingModule(line)} module_version=${told(moduleVersion)} offset=${told(offset)} exception=${told(exceptionCode)}`;
  return ` exit=${told(exitCode)} during=${during ?? "unknown"} ${fault}`;
}

/** One error as the log door takes it. */
export const logLine = (line: ErrorLine): string => {
  const { at, box, kind, job, reader, process: program, processMb } = line;
  const largest = program === undefined || processMb === undefined ? "" : ` process=${program} process_mb=${processMb}`;
  const message = `error=${kind} box=${box} job=${job} reader=${reader}${largest}${browserExit(line)}`;
  return JSON.stringify({ timestamp: new Date(at).toISOString(), message, host: box, unit: "a11y-box", level: "error" });
};

const reason = (error: unknown): string => ((error as Error).cause as Error | undefined)?.message ?? (error as Error).message;

type Read = { figures: FiguresAnswer | null; errors: ErrorsAnswer | null; failures: string[] };

async function readBoth({ transport = controlPlaneTransport, readTimeoutMs = READ_TIMEOUT_MS }: PushDeps, since: number): Promise<Read> {
  const failures: string[] = [];
  const read = <T>(name: string, args: string[]): Promise<T | null> => ask<T>(transport, args, readTimeoutMs)
    .catch((error) => { failures.push(`reading the ${name}: ${reason(error)}`); return null; });
  const [figures, errors] = await Promise.all([read<FiguresAnswer>("figures", ["figures"]), read<ErrorsAnswer>("errors", ["errors", "--since", new Date(since).toISOString()])]);
  return { figures, errors, failures };
}

/** The outbox after a read: the new errors are in it, and `readTo` moves only when every source a later read depends on was read. */
function afterRead(outbox: Outbox, errors: ErrorsAnswer | null, now: number): Outbox {
  if (!errors) return outbox;
  const next = takeIn(outbox, errors.errors, now);
  return errors.unread.some((source) => HOLD_SOURCES.includes(source)) ? next : { ...next, readTo: Date.parse(errors.at) };
}

const sinceOf = (outbox: Outbox, now: number): number => (outbox.readTo === null ? now - LOOKBACK_MS : Math.max(now - LOOKBACK_MS, outbox.readTo - OVERLAP_MS));

/** One run. Returns the exit code. */
export async function push(deps: PushDeps): Promise<number> {
  const { outboxPath, recordPath, cliStatePath, logDoor = LOG_DOOR, now = Date.now, log = (line) => process.stdout.write(`${line}\n`), sendTimeoutMs = SEND_TIMEOUT_MS } = deps;
  const metrics = deps.metrics();
  if (metrics === null) {
    log("no monitoring address is set (tickets.monitoring.metrics), so nothing is sent");
    return 0;
  }
  const at = now();
  let outbox = loadOutbox(outboxPath, log);
  const { figures, errors, failures } = await readBoth(deps, sinceOf(outbox, at));
  outbox = afterRead(outbox, errors, at);
  // A reading without the figure says nothing either way, so the time it has is kept.
  const idle = figures?.samples.find((s) => s.name === IDLE_WHILE_WAITING);
  if (idle) outbox = timeIdle(outbox, idle.value, at);
  // Saved before anything is sent, so a run that is cut here loses no line.
  saveOutbox(outboxPath, outbox);
  outbox = await sendLines(outbox, { outboxPath, logDoor, sendTimeoutMs }, failures);
  const samples = [...(figures?.samples ?? []), ...ownFigures(outbox, at, idle !== undefined), ...cliFigures(cliStatePath, at)];
  let sent: { at: string; status: number; samples: number } | null = null;
  try {
    const status = await send(`${metrics}/api/v1/write`, remoteWriteBody(samples, at), REMOTE_WRITE_HEADERS, sendTimeoutMs);
    sent = { at: new Date(at).toISOString(), status, samples: samples.length };
  } catch (error) { failures.push(`sending the figures: ${reason(error)}`); }
  record(recordPath, at, sent, failures);
  if (failures.length) log(`fleet-figures: ${failures.join("; ")}`);
  return failures.length ? 1 : 0;
}

/** The waiting lines, sent and taken out of the outbox; left in it when the door does not accept them. */
async function sendLines(outbox: Outbox, { outboxPath, logDoor, sendTimeoutMs }: { outboxPath: string; logDoor: string; sendTimeoutMs: number }, failures: string[]): Promise<Outbox> {
  if (!outbox.lines.length) return outbox;
  try {
    await send(`${logDoor}${LOG_PATH}`, `${outbox.lines.map(logLine).join("\n")}\n`, { "content-type": "application/stream+json" }, sendTimeoutMs);
  } catch (error) {
    failures.push(`sending the error lines: ${reason(error)}`);
    return outbox;
  }
  const emptied = { ...outbox, lines: [] };
  saveOutbox(outboxPath, emptied);
  return emptied;
}

/** The figures only the sender knows. `timed` is false when the reading had no idle figure, and then no time is told. */
function ownFigures(outbox: Outbox, at: number, timed: boolean): Sample[] {
  const idleSeconds = outbox.idleWaiting ? Math.round((at - outbox.idleWaiting.since) / 1000) : 0;
  return [
    ...(timed ? [{ name: "a11y_fleet_idle_while_jobs_wait_seconds", labels: {}, value: idleSeconds }] : []),
    { name: "a11y_fleet_error_lines_lost_total", labels: {}, value: outbox.lost },
    { name: "a11y_fleet_error_lines_waiting", labels: {}, value: outbox.lines.length },
  ];
}

const cliFigures = (statePath: string, at: number): Sample[] => copyFigures("fleet-cli", readCheckedState(statePath), at);

/** The last attempt, and the last send the door accepted. */
function record(path: string, at: number, sent: object | null, failures: string[]): void {
  let lastAccepted = sent;
  if (!lastAccepted) {
    try { lastAccepted = (JSON.parse(readFileSync(path, "utf8")) as { sent?: object }).sent ?? null; } catch { /* none yet */ }
  }
  mkdirSync(dirname(path), { recursive: true });
  writeJsonAtomic(path, { attemptedAt: new Date(at).toISOString(), failures, sent: lastAccepted });
}

/** `--print`: what would be sent, and nothing sent or written. */
export async function print(deps: PushDeps): Promise<number> {
  const { now = Date.now, log = (line) => process.stdout.write(`${line}\n`) } = deps;
  const { figures, errors, failures } = await readBoth(deps, now() - LOOKBACK_MS);
  for (const { name, labels, value } of [...(figures?.samples ?? []), ...cliFigures(deps.cliStatePath, now())]) log(`${name}{${Object.entries(labels).map(([k, v]) => `${k}="${v}"`).join(",")}} ${value}`);
  for (const error of errors?.errors ?? []) log(logLine(error));
  for (const failure of failures) log(`fleet-figures: ${failure}`);
  return failures.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  // How to reach the control machine, for a run from a shell; the unit's own `EnvironmentFile` already says it.
  loadFleetEnv();
  const state = join(homedir(), ".local/state/a11ign");
  const deps: PushDeps = {
    metrics: () => metricsAddress(process.env.ATOMAUT_HOST || join(homedir(), ".atomaut/host.json")),
    outboxPath: join(state, "fleet-figures-outbox.json"),
    recordPath: join(state, "fleet-figures.json"),
    cliStatePath: userStatePath("fleet-cli"),
  };
  try {
    process.exitCode = await (process.argv.includes("--print") ? print(deps) : push(deps));
  } catch (error) {
    process.stderr.write(`fleet-figures: ${(error as Error).message.split("\n")[0]}\n`);
    process.exitCode = 1;
  }
}
