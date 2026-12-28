/** The part of a follow that failed. It is written in the state file, so the names are a contract with its readers. */
export const STEPS = ["plays", "fetch", "fast-forward", "install", "move", "swap", "play"] as const;
export type Step = (typeof STEPS)[number];

/** A follow that stopped, at a named step. The reason is one line, because the state file and `fleet status` show it as one. */
export class StepFailure extends Error {
  readonly step: Step;
  /** The commit whose packages were being put in place, when that is what failed. */
  commit: string | null = null;
  constructor(step: Step, reason: string) { super(oneLine(reason)); this.step = step; }
}

const REASON_LIMIT = 400;
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, REASON_LIMIT);

export const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Whatever fails in `work` failed on behalf of `commit`, whichever commit `main` has reached since. */
export function onBehalfOf<T>(commit: string, work: () => T): T {
  try { return work(); } catch (error) {
    if (error instanceof StepFailure) error.commit = commit;
    throw error;
  }
}

/** Run one step; whatever it throws is a failure of that step. */
export function during<T>(step: Step, work: () => T): T {
  try { return work(); } catch (error) { throw error instanceof StepFailure ? error : new StepFailure(step, messageOf(error)); }
}
