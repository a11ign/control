/**
 * THE FLEET JOB SERVICE AND THE `fleet` COMMAND AS PROCESSES, OVER FAKE WORKERS (A11-243, A11-1068): what `service.test.ts` and `move-version.test.ts` share. The
 * fake workers answer `/capture` as the real one does and live in the test's process, so a service that is killed leaves them standing, as a real fleet is.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fakeWorker } from "./fake-fleet.ts";
import type { FakeWorker, FakeWorkerOptions } from "./fake-fleet.ts";
import { JobStore } from "./store.ts";
import type { JobStateFile } from "./types.ts";
import type { JobView } from "./view.ts";

export const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm")).href;
const HERE = new URL(".", import.meta.url).pathname;
const children = new Set<ChildProcess>();
export const cleanups: (() => Promise<void> | void)[] = [];
/** Kill what is still running and remove what was made. Each test file that uses this hands it to `after`. */
export async function cleanUp(): Promise<void> {
  for (const child of children) child.kill("SIGKILL");
  for (const cleanup of cleanups) await cleanup();
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export async function until(what: string, check: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) { if (await check()) return; await sleep(50); }
  throw new Error(`gave up after ${ms} ms waiting for ${what}`);
}

export async function fleetOf(count: number, options: FakeWorkerOptions = {}): Promise<FakeWorker[]> {
  const workers = await Promise.all(Array.from({ length: count }, (_, i) => fakeWorker(`a11y-worker-${i + 2}`, options)));
  cleanups.push(() => Promise.all(workers.map((w) => w.close())).then(() => undefined));
  return workers;
}

/** The lease ledger sits beside the jobs, in a folder the store does not read as a job. */
export const leasesIn = (dir: string): string => join(dir, "leases");

export function storeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "fleet-jobs-e2e-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export type Service = { child: ChildProcess; exited: Promise<number | null>; log: () => string };

/** `program` is the service to run, so a test can start it from a version folder; `env` is added to what it is given. */
export async function startServiceProcess(dir: string, workers: FakeWorker[], { program = join(HERE, "service.fixture.ts"), env = {} }: { program?: string; env?: Record<string, string> } = {}): Promise<Service> {
  const child = spawn(process.execPath, ["--import", TSX, program], {
    env: { ...process.env, A11Y_FLEET_JOBS_DIR: dir, A11Y_FLEET_LEASES_DIR: leasesIn(dir), FAKE_FLEET: JSON.stringify(workers.map(({ name, url }) => ({ name, url }))), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let out = "";
  child.stdout!.on("data", (chunk) => { out += chunk; });
  child.stderr!.on("data", (chunk) => { out += chunk; });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  // The heartbeat of this process: a service started before this one left its own.
  await until("the service's first heartbeat", () => out.includes("started") && JSON.parse(readFileSync(join(dir, "service.json"), "utf8")).pid === child.pid);
  return { child, exited, log: () => out };
}

export type Ran = { code: number | null; stdout: string; stderr: string };

export function fleetCommand(dir: string, args: string[], { pollMs = 300 }: { pollMs?: number } = {}): { done: Promise<Ran>; child: ChildProcess } {
  const child = spawn(process.execPath, ["--import", TSX, join(HERE, "cli.fixture.ts"), ...args], {
    env: { ...process.env, A11Y_FLEET_JOBS_DIR: dir, A11Y_FLEET_LEASES_DIR: leasesIn(dir), FLEET_WAIT_POLL_MS: String(pollMs) }, stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let stdout = "";
  let stderr = "";
  child.stdout!.on("data", (chunk) => { stdout += chunk; });
  child.stderr!.on("data", (chunk) => { stderr += chunk; });
  return { child, done: new Promise<Ran>((resolve) => child.on("exit", (code) => resolve({ code, stdout, stderr }))) };
}
export const fleet = (dir: string, args: string[], options?: { pollMs?: number }): Promise<Ran> => fleetCommand(dir, args, options).done;

export function pagesFile(dir: string, names: string[]): string {
  const path = join(dir, "pages.json");
  writeFileSync(path, JSON.stringify({ sample: names.map((name) => ({ url: `https://pages.test/${name}` })) }));
  return path;
}

export const store = (dir: string) => new JobStore(dir);
export const stateOf = (dir: string, id: string): JobStateFile => {
  const read = store(dir).readState(id);
  assert.ok(read?.ok, `no state for ${id}`);
  return (read as { value: JobStateFile }).value;
};
export const statusJson = async (dir: string, id: string): Promise<JobView> => JSON.parse((await fleet(dir, ["job", "status", id, "--json"])).stdout) as JobView;
export const JOB = /^fj-\d{8}T\d{6}Z-[0-9a-f]{6}$/;

