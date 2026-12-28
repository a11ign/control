/**
 * A DROPPED CONNECTION IS ASKED AGAIN (A11-1072). A play outlives the command that follows it, so one `Connection closed` must not end the
 * follow or lose the bookkeeping after it. Only a connection that failed is asked again: ssh that is missing, or a remote command that ran and
 * failed, is thrown at once. ssh exits 255 for a rejected key too, which cannot be told from a lost connection, so that is waited out.
 *
 * For reads and for writes that can safely be repeated. Never for the start of a play, whose answer may be lost after it started.
 */

/** How long between two asks. */
export const RETRY_EVERY_MS = 5_000;
/** One read's own limit, so a hung connection cannot use up the whole budget: the callers' own default is 30 minutes. */
export const READ_TIMEOUT_MS = 60_000;
/** The least a stretch of failures is waited out, also past the caller's deadline: the play may already have ended. */
export const OUTAGE_GRACE_MS = 2 * 60_000;

/** ssh's own exit status when it could not connect or lost the connection. */
const SSH_FAILED_STATUS = 255;

type SshError = { code?: string; status?: number | null; stderr?: string | Buffer };

/** Time, injected so that no test waits. */
export type Clock = { wait?: (ms: number) => Promise<unknown>; now?: () => number };

/** The control plane did not answer from `since` (epoch ms) until the caller's budget was spent. */
export class ControlPlaneUnread extends Error {
  since: number;
  constructor(since: number, why: string) {
    super(why);
    this.since = since;
  }
}

export function isDroppedConnection(error: unknown): boolean {
  const { code, status } = (error ?? {}) as SshError;
  return status === SSH_FAILED_STATUS || code === "ETIMEDOUT";
}

/** ssh's own last line, never the error's message: that holds the whole command line, the key's path with it. */
export function whySshFailed(error: unknown): string {
  const { code, status, stderr } = (error ?? {}) as SshError;
  if (code === "ETIMEDOUT") return "ssh did not answer in time";
  return String(stderr ?? "").trim().split("\n").at(-1) || `ssh to the control plane failed (${status ?? code ?? "no status"})`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `ask`, again every `RETRY_EVERY_MS` while the connection drops, until the later of `until` and `OUTAGE_GRACE_MS` after the first failure;
 * then `ControlPlaneUnread`. One line at the first failure and one when it answers again.
 */
export async function askAgain<T>(ask: () => T, { until = 0, wait = sleep, now = Date.now }: Clock & { until?: number } = {}): Promise<T> {
  let since: number | null = null;
  for (;;) {
    try {
      const answer = ask();
      if (since !== null) process.stderr.write("\n  the control plane answers again\n");
      return answer;
    } catch (error) {
      if (!isDroppedConnection(error)) throw error;
      if (since === null) {
        since = now();
        process.stderr.write(`\n  the control plane did not answer (${whySshFailed(error)}); asking again every ${RETRY_EVERY_MS / 1000} s\n`);
      }
      if (now() >= Math.max(until, since + OUTAGE_GRACE_MS)) throw new ControlPlaneUnread(since, whySshFailed(error));
    }
    await wait(RETRY_EVERY_MS);
  }
}
