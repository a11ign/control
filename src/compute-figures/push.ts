/**
 * SENDS THE COMPUTE SERVER'S FIGURES TO THE MONITORING (A11-1261), from the agents host, every 30 seconds by a user timer.
 *
 *     node src/compute-figures/push.ts            # ask, send, record
 *     node src/compute-figures/push.ts --print    # ask and print; nothing is sent and nothing written
 *
 * It asks `foresay-server figures`, which the server's gate answers with numbers and nothing else. No collector runs on the server.
 *
 * NO WORD OF SSH IS LOGGED OR RECORDED: an ssh error names the server's address, and this unit's journal goes to the log store. Every failure is a fixed word.
 * A fetch that fails sends no sample, so the server is missing in Grafana and never 0.
 *
 * DISK: the run ends 1 while a disk of the server is over 80% full, which the alert for a unit that keeps failing reports. That alert waits for an hour
 * without a success, so a fetch that fails repeats the last verdict: one missed answer an hour must not hide a full disk.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Sample } from "../fleet-figures/figures.ts";
import { metricsAddress } from "../fleet-figures/metrics-address.ts";
import { REMOTE_WRITE_HEADERS, remoteWriteBody } from "../fleet-figures/remote-write.ts";
import { writeJsonAtomic } from "../fleet-jobs/store.ts";
import { samplesOf } from "./samples.ts";

export const FETCH_TIMEOUT_MS = 15_000;
export const SEND_TIMEOUT_MS = 10_000;
export const DISK_FULL_RATIO = 0.8;
const NO_ANSWER = "no answer from the compute server";

export type PushDeps = {
  /** `tickets.monitoring.metrics`, or null when none is set. */
  metrics: () => string | null;
  /** The command that asks the server. */
  command: { file: string; args: string[] };
  recordPath: string;
  now?: () => number;
  log?: (line: string) => void;
  fetchTimeoutMs?: number;
  sendTimeoutMs?: number;
};

/** The command's JSON answer, or a rejection in fixed words. Its stderr is not read. */
function ask({ command: { file, args }, fetchTimeoutMs = FETCH_TIMEOUT_MS }: PushDeps): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // Its own process group: the command is a script whose ssh would outlive it and hold the pipe open.
    const child = spawn(file, args, { stdio: ["ignore", "pipe", "ignore"], detached: true });
    const limit = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* it has ended */ } }, fetchTimeoutMs);
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("error", () => { clearTimeout(limit); reject(new Error(NO_ANSWER)); });
    child.on("close", (code) => {
      clearTimeout(limit);
      if (code !== 0) return reject(new Error(NO_ANSWER));
      try { resolve(JSON.parse(out)); } catch { reject(new Error("the answer was not JSON")); }
    });
  });
}

/** The samples of one answer, or why there are none. */
async function read(deps: PushDeps): Promise<{ samples: Sample[]; failure: string | null }> {
  try {
    return { samples: samplesOf(await ask(deps)), failure: null };
  } catch (error) { return { samples: [], failure: (error as Error).message }; }
}

/** Posts the samples; the failure in fixed words, or null. */
async function send(url: string, samples: Sample[], at: number, timeoutMs: number): Promise<string | null> {
  try {
    const response = await fetch(`${url}/api/v1/write`, { method: "POST", headers: REMOTE_WRITE_HEADERS, body: new Uint8Array(remoteWriteBody(samples, at)), signal: AbortSignal.timeout(timeoutMs) });
    await response.arrayBuffer();
    return response.ok ? null : `sending the figures: HTTP ${response.status}`;
  } catch { return "sending the figures: no answer"; }
}

/** The used ratio of each mount the answer told of. */
function usedRatios(samples: Sample[]): Record<string, number> {
  return Object.fromEntries(samples.filter((s) => s.name === "host_filesystem_used_ratio").map((s) => [s.labels.mountpoint!, s.value]));
}

/** `full` holds the verdict of each mount at the last answer that told of it. */
type LastRun = { sent: string | null; full: Record<string, boolean> };

function lastRun(path: string): LastRun {
  try {
    const { sent, full } = JSON.parse(readFileSync(path, "utf8")) as Partial<LastRun>;
    return { sent: sent ?? null, full: full ?? {} };
  } catch { return { sent: null, full: {} }; }
}

/** The disks that are full now, each said with how full where this answer told of it. A mount it left out keeps its last verdict. */
function diskVerdicts(last: LastRun["full"], ratios: Record<string, number>): { full: LastRun["full"]; said: string[] } {
  const full = { ...last, ...Object.fromEntries(Object.entries(ratios).map(([mount, ratio]) => [mount, ratio > DISK_FULL_RATIO])) };
  const said = Object.keys(full).filter((mount) => full[mount]).map((mount) => {
    const ratio = ratios[mount];
    return `mount=${mount} ${ratio === undefined ? "at the last answer" : `used=${(ratio * 100).toFixed(1)}%`}`;
  });
  return { full, said };
}

/** One run. Returns the exit code. */
export async function push(deps: PushDeps): Promise<number> {
  const { recordPath, now = Date.now, log = (line) => process.stdout.write(`${line}\n`), sendTimeoutMs = SEND_TIMEOUT_MS } = deps;
  const metrics = deps.metrics();
  if (metrics === null) {
    log("no monitoring address is set (tickets.monitoring.metrics), so nothing is sent");
    return 0;
  }
  const at = now();
  const last = lastRun(recordPath);
  const { samples, failure } = await read(deps);
  const refused = samples.length ? await send(metrics, samples, at, sendTimeoutMs) : null;
  const disks = diskVerdicts(last.full, usedRatios(samples));
  const failures = [failure, refused].filter((f): f is string => f !== null);
  const sent = samples.length && !refused ? new Date(at).toISOString() : last.sent;
  mkdirSync(dirname(recordPath), { recursive: true });
  writeJsonAtomic(recordPath, { attemptedAt: new Date(at).toISOString(), failures, sent, full: disks.full });
  if (failures.length) log(`compute-figures: ${failures.join("; ")}`);
  for (const full of disks.said) log(`compute-figures: error=compute-disk-full ${full}`);
  return refused || disks.said.length ? 1 : 0;
}

/** `--print`: what would be sent, and nothing sent or written. */
export async function print(deps: PushDeps): Promise<number> {
  const { log = (line) => process.stdout.write(`${line}\n`) } = deps;
  const { samples, failure } = await read(deps);
  for (const { name, labels, value } of samples) log(`${name}{${Object.entries(labels).map(([k, v]) => `${k}="${v}"`).join(",")}} ${value}`);
  if (failure) log(`compute-figures: ${failure}`);
  return failure ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  const deps: PushDeps = {
    metrics: () => metricsAddress(process.env.ATOMAUT_HOST || join(homedir(), ".atomaut/host.json")),
    command: { file: join(homedir(), ".local/bin/foresay-server"), args: ["figures"] },
    recordPath: join(homedir(), ".local/state/a11ign/compute-figures.json"),
  };
  try {
    process.exitCode = await (process.argv.includes("--print") ? print(deps) : push(deps));
  } catch (error) {
    // Only the kind of error: a host file that does not parse is quoted in its message.
    process.stderr.write(`compute-figures: the run failed (${(error as NodeJS.ErrnoException).code ?? (error as Error).name})\n`);
    process.exitCode = 1;
  }
}
