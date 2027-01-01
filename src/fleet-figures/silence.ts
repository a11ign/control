/**
 * WHAT A BOX'S SILENCE MEANS to the figures and the error lines (A11-1118): the asleep rule is asked before the sweep's record. PURE.
 */
import { explainedByPowerOff, sweptSilenceStands } from "../fleet-asleep/asleep.ts";
import type { Inputs } from "./inputs.ts";

/** `explainedByPowerOff`, over the figures' inputs. */
export const isAsleep = (box: string, { asleepRecords }: Inputs): boolean => explainedByPowerOff(box, asleepRecords);

/** Since when (epoch) the sweep's finding that the box is unreachable stands (`sweptSilenceStands`, with what the watch heard), or null. */
export function sweptSilentSince(box: string, inputs: Inputs): number | null {
  const { sweep, watch, asleepRecords } = inputs;
  const since = Date.parse(sweep?.boxes[box]?.unreachableSince ?? "");
  if (!sweep || Number.isNaN(since)) return null;
  return sweptSilenceStands(box, { sweptAt: sweep.sweptAt, records: asleepRecords, answeredAt: watch?.boxes[box]?.answeredAt ?? 0 }) ? since : null;
}
