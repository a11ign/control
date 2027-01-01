/**
 * WHAT A BOX'S SILENCE MEANS to the figures and the error lines (A11-1118): the asleep rule is asked before the sweep's record. PURE.
 *
 * The sweep reads the fleet twice, so a box switched off between the two is recorded `unreachableSince` although nobody tried to wake it.
 */
import { asleepSince } from "../fleet-asleep/asleep.ts";
import type { Inputs } from "./inputs.ts";

/** Whether our own power-off explains the box's silence. False when its three records could not be read. The caller has ruled out a parked box. */
export const isAsleep = (box: string, { asleepRecords }: Inputs): boolean =>
  asleepRecords !== null && asleepSince({ name: box, answered: false, parked: false }, asleepRecords) !== null;

/**
 * Since when (epoch) the sweep's finding that the box is unreachable stands, or null. It does not stand for a box that is asleep, nor for one that has
 * answered since that sweep: the watch heard it, or a wake worked and left a newer proof.
 */
export function sweptSilentSince(box: string, inputs: Inputs): number | null {
  const { sweep, watch, asleepRecords } = inputs;
  const since = Date.parse(sweep?.boxes[box]?.unreachableSince ?? "");
  if (!sweep || Number.isNaN(since) || isAsleep(box, inputs)) return null;
  const answeredAt = Math.max(watch?.boxes[box]?.answeredAt ?? 0, asleepRecords?.proofs[box] ?? 0);
  return answeredAt > Date.parse(sweep.sweptAt) ? null : since;
}
