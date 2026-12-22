/**
 * KEEP THE JOB SERVICE'S CHECKOUT ON `main` (A11-839).
 *
 *     node --import <tsx> /root/control/src/checkout-follow/jobs-copy.ts      (a11y-fleet-jobs-follow.timer, every 15 minutes, on the control machine)
 *
 * `/root/fleet-jobs` moved only when somebody ran `fleet-jobs-install.yml`. This runs that play, unchanged, when the checkout is behind and the store holds no queued or
 * running job. The play restarts the service; a job submitted between the check and the restart is resumed by the service's next start.
 */
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SERVICE_CHECKOUT, storeDirFromEnv } from "../fleet-jobs/paths.ts";
import { JobStore } from "../fleet-jobs/store.ts";
import { isTerminal } from "../fleet-jobs/types.ts";
import { exitCodeOf } from "./run-recorded.ts";
import { controlStatePath } from "./state.ts";
import { updateByPlay } from "./update-by-play.ts";
import type { JobsReading, PlayedCopy } from "./update-by-play.ts";

/** The play is written for a machine that reaches the control machine by ssh. This inventory names the control machine as itself. */
const INVENTORY = fileURLToPath(new URL("./this-control-machine.ini", import.meta.url));

/** The store's queued and running jobs. A store or a job that cannot be read may hide one, so it is unreadable and never empty. */
export function jobsInStore(store: JobStore): JobsReading {
  if (!existsSync(store.dir)) return { unreadable: `there is no job store at ${store.dir}` };
  const active: string[] = [];
  for (const id of store.list()) {
    const state = store.readState(id);
    if (state && !state.ok) return { unreadable: `${id}: ${state.reason}` };
    // A job with a request and no state yet is queued; a directory with neither is a submit that has not landed.
    if (state ? !isTerminal(state.value.state) : store.has(id)) active.push(id);
  }
  return { active };
}

export const jobsCopy = (over: Partial<PlayedCopy> = {}): PlayedCopy => ({
  copy: "fleet-jobs",
  checkout: SERVICE_CHECKOUT,
  statePath: controlStatePath("fleet-jobs"),
  readJobs: () => jobsInStore(new JobStore(storeDirFromEnv())),
  proveInstall: true,
  play: "fleet-jobs-install.yml",
  playArgs: ["-i", INVENTORY],
  ...over,
});

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  process.exitCode = exitCodeOf(() => updateByPlay(jobsCopy()));
}
