/**
 * MAY THE RUNNING SERVICE BE STOPPED NOW (A11-1068, the Decision of 2026-12-28 on the review of control#245). A service that drains keeps its boxes booked, and says so
 * in its heartbeat (`drains`). One that does not say so is stopped only when no job is queued or running. That is the first move, from a version older than this.
 *
 *     node --import <tsx> src/fleet-jobs/stop-gate.ts      exit 0 when no job is queued or running; 1 naming each that is. Writes nothing.
 */
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { storeDirFromEnv } from "./paths.ts";
import { JobStore } from "./store.ts";
import { isTerminal } from "./types.ts";
import type { JobState } from "./types.ts";
import { HEARTBEAT_STALE_MS } from "./view.ts";
import type { ServiceBeat } from "./view.ts";

/** Whether `state.json` names a final state, read without asking its version: a branch being proven may have finished a job this code cannot read. */
export function hasEnded(store: JobStore, id: string): boolean {
  try { return isTerminal((JSON.parse(readFileSync(join(store.jobDir(id), "state.json"), "utf8")) as { state: JobState }).state); } catch { return false; }
}

/** The queued and running jobs. A state that cannot be read may hide one, so it counts; a directory with neither file is a submit that has not landed. */
export const activeJobs = (store: JobStore): string[] => store.list().filter((id) => !hasEnded(store, id) && (store.readState(id) !== null || store.has(id)));

/** Why the service behind this store may not be stopped now, or null. A heartbeat that is missing or stale is no running service. */
export function stopRefusal(store: JobStore, now: number = Date.now()): string | null {
  let beat: ServiceBeat;
  try { beat = JSON.parse(readFileSync(store.servicePath(), "utf8")) as ServiceBeat; } catch { return null; }
  if (beat.drains || !(now - Date.parse(beat.heartbeatAt) < HEARTBEAT_STALE_MS)) return null;
  const jobs = activeJobs(store);
  return jobs.length ? `the running job service cannot keep its boxes booked while it stops, and a job is queued or running (${jobs.join(", ")})` : null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  const jobs = activeJobs(new JobStore(storeDirFromEnv()));
  for (const id of jobs) console.error(`queued or running: ${id}`);
  process.exitCode = jobs.length ? 1 : 0;
}
