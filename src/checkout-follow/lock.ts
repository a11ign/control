import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";

/** An install takes a second or two, and a minute with an empty cache: the second of two units waits for the first and finds the work done. */
export const LOCK_WAIT_SECONDS = 120;

/**
 * One lock for one checkout, held until `release`. `flock(1)` locks the open file this process hands it as descriptor 3, and the lock belongs to that open file: it stays
 * when `flock` exits, and the kernel drops it when this process ends, however it ends. Null when it was not free within the wait.
 */
export const takeCheckoutLock = (gitDir: string, waitSeconds: number = LOCK_WAIT_SECONDS): { release: () => void } | null =>
  takeFileLock(join(gitDir, "a11y-follow.lock"), waitSeconds);

/** The same, on the lock file at `path`. */
export function takeFileLock(path: string, waitSeconds: number): { release: () => void } | null {
  const file = openSync(path, "a");
  const locked = spawnSync("flock", ["-w", String(waitSeconds), "3"], { stdio: ["ignore", "ignore", "inherit", file] });
  if (locked.status === 0) return { release: () => closeSync(file) };
  closeSync(file);
  if (locked.error) throw locked.error;
  return null;
}
