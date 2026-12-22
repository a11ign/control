/** Copies of control as their updaters leave them, for the tests of what `fleet status` makes of one. */
import type { ControlMachineCopies, CopyReading } from "./alerts.ts";
import type { FollowState } from "./state.ts";

const COMMIT = "b88c94937530716908f0da44291822c8e7d81cba";

/** A copy on `main`, looked at just now, with whatever is given changed. */
export const copyAt = (now: Date, over: Partial<FollowState> = {}, name = "control-machine:/root/control"): CopyReading => ({
  name, pinsChangedAt: null,
  state: { copy: "control", head: COMMIT, target: COMMIT, behindSince: null, failure: null, unfinishedPlayFrom: null, checkedAt: now.toISOString(), ...over },
});

export const copiesOnMain = (now: Date): ControlMachineCopies => ({ control: copyAt(now), jobs: copyAt(now, {}, "control-machine:/root/fleet-jobs") });
