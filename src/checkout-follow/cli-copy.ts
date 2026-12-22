/**
 * KEEP THE AGENTS HOST'S `fleet` COMMAND ON `main` (A11-839).
 *
 *     node ~/.atomaut/fleet-cli/src/checkout-follow/cli-copy.ts      (a11ign-fleet-cli-follow.timer, every 15 minutes, on the agents host)
 *
 * It runs from the checkout it updates. When that is behind `main` and the job service has no queued or running job, it runs `fleet-cli-agents-install.yml`, which puts
 * the old commit and its packages back when the new one fails its read-back.
 */
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { messageOf } from "./failure.ts";
import { exitCodeOf } from "./run-recorded.ts";
import { userStatePath } from "./state.ts";
import { updateByPlay } from "./update-by-play.ts";
import type { JobsReading, PlayedCopy } from "./update-by-play.ts";

const CHECKOUT = fileURLToPath(new URL("../../", import.meta.url));
const LIST_TIMEOUT_MS = 90_000;

/** One `fleet job list` for each state: a single list stops at its limit, newest first, and could leave out an old job that is still running. */
export function jobsFromCli(cli: string = fileURLToPath(new URL("../fleet-jobs/cli.ts", import.meta.url))): JobsReading {
  const active: string[] = [];
  for (const state of ["queued", "running"]) {
    const list = spawnSync(process.execPath, [cli, "job", "list", "--state", state, "--json"], { encoding: "utf8", timeout: LIST_TIMEOUT_MS });
    if (list.error || list.status !== 0) return { unreadable: `fleet job list: ${list.error?.message ?? (list.stderr.trim() || `exited ${list.status}`)}` };
    try { active.push(...(JSON.parse(list.stdout) as { id: string }[]).map(({ id }) => id)); } catch (error) {
      return { unreadable: `fleet job list did not answer a list of jobs: ${messageOf(error)}` };
    }
  }
  return { active };
}

export const cliCopy = (over: Partial<PlayedCopy> = {}): PlayedCopy => ({
  copy: "fleet-cli",
  checkout: CHECKOUT,
  statePath: userStatePath("fleet-cli"),
  readJobs: () => jobsFromCli(),
  proveInstall: false,
  play: "fleet-cli-agents-install.yml",
  playArgs: [],
  ...over,
});

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  process.exitCode = exitCodeOf(() => updateByPlay(cliCopy()));
}
