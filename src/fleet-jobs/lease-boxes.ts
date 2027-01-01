/**
 * WHETHER EACH BOX IS WORKING, AND WHOSE TRIAL IT IS ON (A11-1088), for `fleet lease list --json`: a run can wait for N free boxes, or for a named one.
 * The leases are in the same answer, so a row does not repeat them. No box is asked anything, and one that auto-off switched off is not out:
 * the sweep's finding that it is unreachable is held to the asleep rule (`sweptSilenceStands`).
 */
import { sweptSilenceStands } from "../fleet-asleep/asleep.ts";
import type { AsleepRead } from "../fleet-asleep/asleep.ts";
import { parkedWords } from "../fleet-parked.ts";
import type { SinceRead, SinceRecord } from "../fleet-since.ts";
import type { IdleFleet } from "./idle-boxes.ts";

/** `out` is why the box is not working, in words, and `trial` the owner in its trial record. */
export type LeaseBox = { box: string; out: string | null; trial: string | null };

/** A sweep that has not run, or whose record cannot be read, is not proof that every box answers. */
function sweepRecord(sweep: SinceRead): SinceRecord {
  if ("record" in sweep) return sweep.record;
  throw new Error("missing" in sweep ? "no sweep has run yet (a11y-fleet-sweep.timer)" : sweep.unreadable);
}

/**
 * One row for each inventory box, in inventory order. The first reason that applies is given, and a trial excuses drift and nothing else. When the
 * power-off's records cannot be read, the sweep's finding stands. PURE.
 */
export function leaseBoxes({ boxes, drifting, trials }: IdleFleet, sweep: SinceRead, asleep: AsleepRead): LeaseBox[] {
  const { sweptAt, boxes: swept } = sweepRecord(sweep);
  const records = "unreadable" in asleep ? null : asleep;
  return boxes.map(({ name, parked }) => {
    const trial = trials.find((record) => record.box === name)?.owner ?? null;
    const unreachableSince = swept[name]?.unreachableSince;
    const unreachable = unreachableSince && sweptSilenceStands(name, { sweptAt, records }) ? `unreachable since ${unreachableSince}` : null;
    const drift = trial === null ? drifting[name] ?? null : null;
    return { box: name, out: parked ? parkedWords(parked) : unreachable ?? drift, trial };
  });
}
