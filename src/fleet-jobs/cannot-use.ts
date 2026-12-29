/**
 * WHICH BOXES A JOB THAT NAMES NONE CANNOT USE (A11-1114), by the records alone. PURE: no box is asked anything, and a held box is judged like a free one.
 * Its queue entry reserves every other box, so this is kept right while it waits. The rule is the one `fleet job list` uses (`wouldBeGiven`).
 */
import { wouldBeGiven } from "./idle-boxes.ts";
import type { IdleFleet } from "./idle-boxes.ts";
import type { JobRequest } from "./types.ts";

/** None for a job that named its boxes: it reserves those and no others. */
export function cannotUse(request: JobRequest, fleet: IdleFleet): string[] {
  if (request.boxes.kind === "named") return [];
  return fleet.boxes.filter((box) => !wouldBeGiven(request, box, fleet)).map((box) => box.name);
}
