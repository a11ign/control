import type { JobRequest, JobStateFile, CaptureRecord } from "../fleet-jobs/types.ts";
import type { FollowState } from "../checkout-follow/state.ts";
import type { ServiceBeat } from "../fleet-jobs/view.ts";
import type { Ledger } from "../fleet-leases/types.ts";
import type { FreezeDay } from "../fleet-leases/freeze-day.ts";
import type { SinceRecord } from "../fleet-since.ts";
import type { BoxWatch } from "./box-watch.ts";
import type { TrialFigures } from "../fleet-trial-waits/commands.ts";
import type { AsleepRecords } from "../fleet-asleep/asleep.ts";

export type Job = { id: string; request: JobRequest; state: JobStateFile | null; cancelled: boolean };
/** One line of a play's recap that counts a failure: an update that failed on a box. */
export type PlayFailure = { unit: string; box: string; at: number };

export const SOURCES = ["inventory", "ledger", "jobs", "sweep", "freeze", "plays", "box_watch", "power", "service", "copies", "trial_waits"] as const;
export type Source = (typeof SOURCES)[number];

/** Everything the figures and the errors are worked out from. Null is a record that could not be read. */
export type Inputs = {
  now: number;
  inventory: { name: string; parked: boolean }[] | null;
  ledger: Ledger | null;
  jobs: Job[] | null;
  record: (job: string, file: string) => CaptureRecord | null;
  sweep: SinceRecord | null;
  freeze: FreezeDay | null;
  plays: PlayFailure[] | null;
  watch: BoxWatch | null;
  /** The boxes the idle power-off has switched off. */
  offBoxes: string[] | null;
  /** The power-off's stamps with the wake proofs (A11-1108), null when either could not be read. */
  asleepRecords: AsleepRecords | null;
  beat: ServiceBeat | null;
  /** What the updaters of `/root/control` and the job service's copy last found. */
  copies: { control: FollowState | null; jobs: FollowState | null };
  /** Which trial boxes are idle and how many tickets wait (A11-1092). */
  trials: TrialFigures | null;
  sources: Record<Source, boolean>;
};
