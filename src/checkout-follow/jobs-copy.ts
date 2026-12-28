/**
 * KEEP THE JOB SERVICE'S COPY OF CONTROL ON `main` (A11-839, A11-1068).
 *
 *     node --import <tsx> /root/control/src/checkout-follow/jobs-copy.ts      (a11y-fleet-jobs-follow.timer, every 5 minutes, on the control machine)
 *
 * `/root/fleet-jobs` is a link to the version in use. When that is behind `main` this runs `fleet-jobs-install.yml`, which builds `main` in a folder of its own, switches
 * the link and restarts the service, while jobs run: the service stops sending captures, keeps the ones under way, and the new one resumes the same jobs. A running
 * service that does not say it drains is the exception (`fleet-jobs/stop-gate.ts`): it is moved when no job is queued or running.
 * Then it removes the versions nothing uses any more.
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stopRefusal } from "../fleet-jobs/stop-gate.ts";
import { SERVICE_CHECKOUT, storeDirFromEnv } from "../fleet-jobs/paths.ts";
import { JobStore } from "../fleet-jobs/store.ts";
import { removeOldVersions } from "./old-versions.ts";
import { exitCodeOf } from "./run-recorded.ts";
import { controlStatePath } from "./state.ts";
import { updateByPlay } from "./update-by-play.ts";
import type { PlayedCopy } from "./update-by-play.ts";

/** The play is written for a machine that reaches the control machine by ssh. This inventory names the control machine as itself. */
const INVENTORY = fileURLToPath(new URL("./this-control-machine.ini", import.meta.url));

export const jobsCopy = (over: Partial<PlayedCopy> = {}): PlayedCopy => ({
  copy: "fleet-jobs",
  checkout: SERVICE_CHECKOUT,
  statePath: controlStatePath("fleet-jobs"),
  play: "fleet-jobs-install.yml",
  mustWait: () => stopRefusal(new JobStore(storeDirFromEnv())),
  playArgs: ["-i", INVENTORY],
  ...over,
});

/** The commit the service says it runs, from its heartbeat. Undefined when there is none to read. */
function runningCommit(storeDir: string): string | undefined {
  try { return (JSON.parse(readFileSync(new JobStore(storeDir).servicePath(), "utf8")) as { commit?: string }).commit; } catch { return undefined; }
}

/** One firing: update, then remove old versions, whatever the update came to. Returns the update's exit code. */
export function followJobs(copy: PlayedCopy = jobsCopy(), storeDir: string = storeDirFromEnv()): number {
  const code = updateByPlay(copy);
  // A service that was not restarted after a switch still runs from a folder the link no longer names.
  removeOldVersions({ link: copy.checkout, root: `${copy.checkout}-versions`, running: runningCommit(storeDir) });
  return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  process.exitCode = exitCodeOf(() => followJobs());
}
