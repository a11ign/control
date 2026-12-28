/**
 * ONE CHANGE AT A TIME TO A FILE ON THE CONTROL PLANE (A11-244, shared with the trial waits by A11-1092). The lock file is created with `wx` and holds the
 * pid. Every writer is on the one control-plane host, so a lock whose pid is dead (`process.kill(pid, 0)` gives `ESRCH`), or that is older than any critical
 * section, is broken and the take retried. A lock still held after `lockWaitMs` throws what `busy` makes, and every caller reads that as "not now".
 */
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type FileLockOptions = {
  lockWaitMs: number;
  /** For a test to prove a dead pid's lock is broken. */
  pid: number;
  busy: (message: string) => Error;
  /** What is locked, for the message: `the lease ledger`. */
  what: string;
};

/** No critical section takes anything like this long, so a lock this old is a holder that is gone, whatever its pid says (a pid can be reused). */
const LOCK_MAX_AGE_MS = 30_000;

const sleepSync = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

const isAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
};

function holderOfLock(lockPath: string): number | null {
  try {
    const pid = Number(readFileSync(lockPath, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch { return null; }
}

/** Whether the lock file is one to break: its pid is dead, it has no pid and is old, or it is older than any critical section can be (a reused pid). */
function lockIsStale(lockPath: string, lockWaitMs: number): boolean {
  const pid = holderOfLock(lockPath);
  let ageMs: number;
  try { ageMs = Date.now() - statSync(lockPath).mtimeMs; } catch { return false; }
  if (ageMs >= LOCK_MAX_AGE_MS) return true;
  return pid === null ? ageMs >= lockWaitMs : !isAlive(pid);
}

/**
 * Break a stale lock. Two waiters that both see a dead pid must not both unlink, or the second removes the lock the first has just taken; so the
 * check and the unlink are done under `<lock>.break`, a lock of its own that is held for a few microseconds. Only a breaker removes a lock that
 * its owner has not released, and a lock cannot be created while one exists, so within the break lock the stale lock is still the one that was checked.
 */
function breakIfStale(lockPath: string, lockWaitMs: number): boolean {
  if (!lockIsStale(lockPath, lockWaitMs)) return false;
  const breaking = `${lockPath}.break`;
  try {
    closeSync(openSync(breaking, "wx"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    try { if (Date.now() - statSync(breaking).mtimeMs >= LOCK_MAX_AGE_MS) unlinkSync(breaking); } catch { /* gone already */ }
    return false;
  }
  try {
    if (lockIsStale(lockPath, lockWaitMs)) unlinkSync(lockPath);
  } catch { /* the lock went away by itself */ } finally {
    try { unlinkSync(breaking); } catch { /* already gone */ }
  }
  return true;
}

function acquire(lockPath: string, { lockWaitMs, pid, busy, what }: FileLockOptions): void {
  mkdirSync(dirname(lockPath), { recursive: true });
  const until = Date.now() + lockWaitMs;
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx");
      writeFileSync(fd, String(pid));
      closeSync(fd);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (breakIfStale(lockPath, lockWaitMs)) continue;
    if (Date.now() >= until) throw busy(`${what} lock is held (${holderOfLock(lockPath) ?? "unknown pid"}) and did not clear in ${lockWaitMs}ms`);
    sleepSync(5);
  }
}

/** Run `change` while holding the lock of `path`, which is `path` with `.lock` in place of `.json`. */
export function withFileLock<T>(path: string, options: FileLockOptions, change: () => T): T {
  const lockPath = `${path.replace(/\.json$/, "")}.lock`;
  acquire(lockPath, options);
  try { return change(); } finally {
    try { unlinkSync(lockPath); } catch { /* already gone */ }
  }
}
