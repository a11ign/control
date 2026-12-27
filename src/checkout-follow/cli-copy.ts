/**
 * KEEP THE AGENTS HOST'S `fleet` COMMAND ON `main` (A11-839, A11-1068).
 *
 *     node ~/.atomaut/fleet-cli/src/checkout-follow/cli-copy.ts      (a11ign-fleet-cli-follow.timer, every 5 minutes, on the agents host)
 *
 * `~/.atomaut/fleet-cli` is a link to the version in use. When that is behind `main` it runs `fleet-cli-agents-install.yml`, which builds `main` in a folder of its own and
 * switches the link, so it waits for no job: a command that is running keeps the folder it started in. Then it removes the versions nothing uses any more.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { removeOldVersions } from "./old-versions.ts";
import { exitCodeOf } from "./run-recorded.ts";
import { userStatePath } from "./state.ts";
import { updateByPlay } from "./update-by-play.ts";
import type { PlayedCopy } from "./update-by-play.ts";

/** By the link, and never by where this file is: that is one version's folder. */
export const cliCopy = (over: Partial<PlayedCopy> = {}): PlayedCopy => ({
  copy: "fleet-cli",
  checkout: join(homedir(), ".atomaut/fleet-cli"),
  statePath: userStatePath("fleet-cli"),
  play: "fleet-cli-agents-install.yml",
  playArgs: [],
  ...over,
});

/** One firing: update, then remove old versions, whatever the update came to. Returns the update's exit code. */
export function followCli(copy: PlayedCopy = cliCopy()): number {
  const code = updateByPlay(copy);
  removeOldVersions({ link: copy.checkout, root: `${copy.checkout}-versions` });
  return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  process.exitCode = exitCodeOf(() => followCli());
}
