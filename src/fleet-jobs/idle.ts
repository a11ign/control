/**
 * THE IDLE BEFORE A JOB'S FIRST CAPTURE (`fleet capture submit --idle-before`, A11-1002), for a fault that shows only on a box nobody has touched
 * for a while. The job holds its lease, so no other job or scheduled task gets the boxes, and sends them nothing until `until`. The clock, the
 * sleep and the "stop now" question are handed in; `runner.ts` owns the lease and the state.
 */
import type { CaptureEntry, IdleWindow, JobStateFile } from "./types.ts";

/** The fault this was built for needs about 10 minutes; the lease keeps others off the boxes all that time, so a mistyped number must not hold them for hours. */
export const MAX_IDLE_MINUTES = 60;

/** Why this is not a number of minutes to idle, or null. */
export const idleRefusal = (minutes: unknown): string | null =>
  typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_IDLE_MINUTES
    ? null : `--idle-before is a whole number of minutes, from 1 to ${MAX_IDLE_MINUTES}`;

export const idleFrom = (minutes: number, now: number): IdleWindow =>
  ({ minutes, from: new Date(now).toISOString(), until: new Date(now + minutes * 60_000).toISOString() });

/**
 * Whether any capture has been sent to a box. One that was bounced back, or is re-captured after a restart, was sent although it has no start now; the
 * note on a skipped one says why it was never sent.
 */
export const captureSent = (captures: CaptureEntry[]): boolean =>
  captures.some((c) => c.startedAt !== undefined || c.bounces !== undefined || (c.status !== "skipped" && c.note !== undefined));

export type Idling = IdleWindow & { boxes: string[] };

/** The boxes a running job is idling at this moment and until when, or null: it has no idle, the time has passed, or a capture has been sent. PURE. */
export function idlingOf(state: JobStateFile | null, now: number): Idling | null {
  if (state?.state !== "running" || !state.idle || captureSent(state.captures) || now >= Date.parse(state.idle.until)) return null;
  const boxes = [...new Set(state.captures.filter((c) => c.status === "pending").map((c) => c.box))];
  return boxes.length ? { boxes, ...state.idle } : null;
}

export const idlingLine = ({ boxes, until, minutes }: Idling): string =>
  `idling: ${boxes.join(", ")} until ${until} (${minutes} min; nothing is sent to them)`;

/** Whose boxes these are: null when the job holds its lease, `{}` when that cannot be told now, or each box another job holds. */
export type Holding = Record<string, string[]> | null;

/**
 * Wait until the idle has ended with the lease held, or until `stopped`. `window` is asked every time, because a lease that lapsed starts the idle
 * again. Returns who holds the boxes when another job has them, so that nothing is captured on them as if they had been idle; else null.
 */
export async function waitOutIdle({ window, holding, now, sleep, stopped, pollMs }: {
  window: () => IdleWindow; holding: () => Holding; now: () => number; sleep: (ms: number) => Promise<void>; stopped: () => boolean; pollMs: number;
}): Promise<Record<string, string[]> | null> {
  while (!stopped()) {
    const heldBy = holding();
    if (heldBy && Object.keys(heldBy).length) return heldBy;
    const left = Date.parse(window().until) - now();
    if (!heldBy && left <= 0) return null;
    await sleep(left > 0 ? Math.min(pollMs, left) : pollMs);
  }
  return null;
}
