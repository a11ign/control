/**
 * WHICH BOXES A JOB CANNOT USE, AND WHY, by the records alone. PURE: no box is asked anything, and a held box is judged like a free one. The queue entry of
 * a job that names none reserves every box but these (A11-1114, `cannotUse`), and `fleet job status` gives the reason for each (A11-1166, `leftOut`). The
 * rule is the one `fleet job list` uses (`notGivenReason`).
 */
import { notGivenReason, wouldBeGiven } from "./idle-boxes.ts";
import type { IdleFleet } from "./idle-boxes.ts";
import type { JobRequest } from "./types.ts";

/** None for a job that named its boxes: it reserves those and no others. */
export function cannotUse(request: JobRequest, fleet: IdleFleet): string[] {
  if (request.boxes.kind === "named") return [];
  return fleet.boxes.filter((box) => !wouldBeGiven(request, box, fleet)).map((box) => box.name);
}

export type LeftOut = { box: string; reason: string };

/** What the service's place says of a box when no record does: it found it not ready, or the job takes no box twice. */
export const NOT_READY_OR_HAD = "not ready when the service last looked, or the job has had it";

/**
 * Why each box a queued job may not be given is left out, in box order (A11-1166): the records' reason, or else that the job's place in the queue says it
 * cannot use it (`placed`). A job that named its boxes is asked about those only.
 */
export function leftOut(request: JobRequest, fleet: IdleFleet, placed: readonly string[]): LeftOut[] {
  const asked = request.boxes.kind === "named" ? request.boxes.names : null;
  return fleet.boxes.filter((box) => asked === null || asked.includes(box.name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))
    .flatMap((box) => {
      const reason = notGivenReason(request, box, fleet) ?? (placed.includes(box.name) ? NOT_READY_OR_HAD : null);
      return reason === null ? [] : [{ box: box.name, reason }];
    });
}
