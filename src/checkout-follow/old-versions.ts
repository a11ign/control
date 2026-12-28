/**
 * REMOVE THE VERSION FOLDERS NOTHING USES ANY MORE (A11-1068, docs/control-copies.md).
 *
 * A `fleet` command keeps the version it started with, and its command line names the link and not the version, so no process list says who runs what. The longest a command
 * can run is a `fleet job wait` of `MAX_WAIT_MS`, so a folder that was replaced longer ago than that has no one in it.
 *
 * The job service's command line names the link too, and it does say which commit it runs (its heartbeat): that folder is in use whatever the link names.
 *
 * A folder the link does not name gets `versions/<name>.left`, holding the time it was first seen so; past the limit it is removed with that mark. A folder that is linked
 * again loses its mark. Only direct children of `versions/` are ever removed.
 */
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_WAIT_MS } from "../fleet-jobs/duration.ts";
import { gitIn } from "./git.ts";

/** An hour above the longest wait. */
export const OLD_VERSION_LIMIT_MS = MAX_WAIT_MS + 60 * 60_000;
const MARK = ".left";

/** `link` is the path everything runs from, `root` holds `repo.git` and `versions/`, `running` is a commit known to be running. Returns the names removed. */
export function removeOldVersions({ link, root, running }: { link: string; root: string; running?: string }, now: number = Date.now()): string[] {
  const versions = join(root, "versions");
  // With no link to read there is no saying which folder is in use.
  if (!existsSync(link) || !existsSync(versions)) return [];
  const inUse = realpathSync(link);
  const entries = readdirSync(versions, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const isRunning = (name: string): boolean => name === running || name === `before-${running}`;
  const removed = folders.filter((name) => agedOut(join(versions, name), isRunning(name) || realpathSync(join(versions, name)) === inUse, now));
  for (const entry of entries) {
    if (entry.name.endsWith(MARK) && !folders.includes(entry.name.slice(0, -MARK.length))) rmSync(join(versions, entry.name), { force: true });
  }
  if (removed.length) gitIn(join(root, "repo.git")).read("worktree", "prune");
  return removed;
}

/** Mark, unmark or remove one folder; true when it was removed. */
function agedOut(folder: string, inUse: boolean, now: number): boolean {
  const mark = `${folder}${MARK}`;
  if (inUse) { rmSync(mark, { force: true }); return false; }
  const since = leftAt(mark);
  if (since === null) { writeFileSync(mark, `${new Date(now).toISOString()}\n`); return false; }
  if (now - since <= OLD_VERSION_LIMIT_MS) return false;
  rmSync(folder, { recursive: true, force: true });
  rmSync(mark, { force: true });
  return true;
}

/** When the folder was first seen unused; null when no mark says so. */
function leftAt(mark: string): number | null {
  if (!existsSync(mark)) return null;
  const at = Date.parse(readFileSync(mark, "utf8").trim());
  return Number.isNaN(at) ? null : at;
}
