/**
 * THE TRIALS, READ ON THE CONTROL PLANE ITSELF (A11-835): the trial file and the owners' fleet jobs, from this host's disk.
 *
 * `fleet:status` on another host reads both over the network. The hourly drift check, the sweep and the remote half of `fleet status` run where the files are, and the
 * drift check may start no process (`no-scheduled-install.test.ts`), so they read them here. What cannot be read is said, never read as "no trials" or "no jobs".
 */
import { existsSync, readFileSync } from "node:fs";
import { TRIALS_PATH, parseTrials } from "./fleet-trials.ts";
import type { OwnerJob, TrialReading, TrialsRead } from "./fleet-trials.ts";
import { JobStore } from "./fleet-jobs/store.ts";
import { isTerminal } from "./fleet-jobs/types.ts";
import { storeDirFromEnv } from "./fleet-jobs/paths.ts";

/** The trial file. No file is no trials; one that exists and cannot be read is `unreadable`. */
export function readTrialsHere(path: string = TRIALS_PATH, read: (path: string) => string = (file) => readFileSync(file, "utf8")): TrialsRead {
  try {
    return parseTrials(read(path));
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { records: [] };
    return { unreadable: `${path} could not be read: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
}

/**
 * The jobs booked under `owner`, or null when they could not all be read. A request that cannot be read may be the owner's, so it is not passed over unless the
 * service has already failed that job (`JobStore.failUnreadable` leaves the damaged request in place for ever). A host with no job store is not the control plane.
 */
export function ownerJobsHere(owner: string, store: JobStore = new JobStore(storeDirFromEnv())): OwnerJob[] | null {
  if (!existsSync(store.dir)) return null;
  try {
    const jobs: OwnerJob[] = [];
    for (const id of store.list()) {
      const request = store.readRequest(id);
      if (request === null) continue; // a submit still in flight is not a job yet (`JobStore.writeRequest`)
      const state = store.readState(id);
      if (!request.ok && state?.ok && isTerminal(state.value.state)) continue;
      if (!request.ok) return null;
      if (request.value.label !== owner) continue;
      if (state !== null && !state.ok) return null;
      jobs.push(state === null ? { state: "queued", finishedAt: null } : { state: state.value.state, finishedAt: state.value.finishedAt });
    }
    return jobs;
  } catch {
    return null;
  }
}

/** Both, as `excuseTrials` takes them. A person may run `fleet:drift` on a host that has neither, and "no trials" would be false there. */
export function trialReadingHere({ path = TRIALS_PATH, store = new JobStore(storeDirFromEnv()) }: { path?: string; store?: JobStore } = {}): TrialReading {
  const trials = existsSync(store.dir) ? readTrialsHere(path) : { unreadable: `the trials are on the control plane, and this host has no job store (${store.dir})` };
  return { trials, jobsOf: (owner) => ownerJobsHere(owner, store) };
}
