/**
 * A JOB THAT STARTS ON THE BOXES THAT ARE FREE AND TAKES THE OTHERS AS THEY COME FREE (A11-1065). PURE: which jobs do, what one still waits for, and how
 * the pages it has not sent are shared with a box that joins. The service (`runner.ts`) does the booking and the waking.
 */
import { UNPLACED } from "./plan.ts";
import type { CaptureEntry, JobRequest, JobStateFile } from "./types.ts";

export type Flexibility = Pick<JobRequest, "boxes"> & Partial<Pick<JobRequest, "kind" | "cases" | "allAtOnce" | "everyBox" | "eachBox" | "idleBefore" | "sameBoxAs">>;

/**
 * Whether a job starts on any of its boxes: a page job (trial jobs included) that names two or more, or asks for a count. Not one that
 * says it needs them all (`--all-at-once`, `--every-box`), one whose proof is about the whole set (`--each-box`, `--idle-before`), a job of cases (a
 * group goes whole) or a facts read. A `--same-box-as` job always takes its boxes one at a time (`same-box.ts`). THE ONLY PLACE THAT DECIDES THIS.
 */
export function startsOnAny({ boxes, kind, cases, allAtOnce, everyBox, eachBox, idleBefore, sameBoxAs }: Flexibility): boolean {
  if (sameBoxAs !== undefined) return true;
  if (kind === "facts" || cases !== undefined || allAtOnce || everyBox || eachBox || idleBefore !== undefined) return false;
  return boxes.kind === "named" ? boxes.names.length >= 2 : boxes.kind === "count" && boxes.count >= 1;
}

/** The boxes a job waits for: how many, and their names when it named them. */
export type Wanted = { count: number; names: string[] };

export const NOTHING: Wanted = { count: 0, names: [] };

/** What a job still waits for when `had` are the boxes it has had or has given up on. A job that does not start on any box waits for none here. */
export function wantedAfter(request: Flexibility, had: Iterable<string>): Wanted {
  // A `--same-box-as` job's boxes are not the ones it asked for: `same-box.ts` says which it wants.
  if (!startsOnAny(request) || request.sameBoxAs !== undefined) return NOTHING;
  const { boxes } = request;
  const gone = new Set(had);
  if (boxes.kind === "named") {
    const names = boxes.names.filter((name) => !gone.has(name));
    return { count: names.length, names };
  }
  return boxes.kind === "count" ? { count: Math.max(0, boxes.count - gone.size), names: [] } : NOTHING;
}

/** Every box a job's state has had: the ones it was given and the ones it dropped. */
export const hadBoxes = ({ boxes, dropped }: Pick<JobStateFile, "boxes" | "dropped">): Set<string> => new Set([...boxes, ...dropped.map((d) => d.box)]);

/** What a running job still waits for: nothing once it has stopped waiting. */
export const wantedBy = (request: Flexibility, state: Pick<JobStateFile, "boxes" | "dropped" | "stoppedWaiting">): Wanted =>
  state.stoppedWaiting ? NOTHING : wantedAfter(request, hadBoxes(state));

export const unplaced = (captures: CaptureEntry[]): CaptureEntry[] => captures.filter((c) => c.status === "pending" && c.box === UNPLACED);

const pendingOn = (captures: CaptureEntry[], box: string): CaptureEntry[] => captures.filter((c) => c.status === "pending" && c.box === box);

/**
 * How many boxes joining now could be given something: one for each unplaced capture, and one for each unsent capture a box has beyond its next. A job
 * never asks for more boxes than this.
 */
export function roomFor(captures: CaptureEntry[], live: string[]): number {
  return unplaced(captures).length + live.reduce((sum, box) => sum + Math.max(0, pendingOn(captures, box).length - 1), 0);
}

const holds = (captures: CaptureEntry[], box: string, page: string): boolean => captures.some((c) => c.box === box && c.page === page);

/** The last unsent capture that `joiner` may take from the box with the most, if that box has two more than `joiner`; else from the next such box. */
function nextToMove(captures: CaptureEntry[], joiner: string, donors: string[]): CaptureEntry | undefined {
  const mine = pendingOn(captures, joiner).length;
  const loaded = donors.map((box) => pendingOn(captures, box)).filter((pending) => pending.length - mine >= 2).sort((a, b) => b.length - a.length);
  return loaded.flatMap((pending) => [...pending].reverse()).find((c) => !holds(captures, joiner, c.page));
}

/**
 * Give a box that joins its share: the unplaced captures first, then unsent ones from the box with the most, one at a time, until the two differ by at
 * most one. It never takes a second pass of a page it has, and a capture already sent does not move. PURE apart from the entries' `box`.
 */
export function shareWith(captures: CaptureEntry[], joiner: string, live: string[]): void {
  for (const capture of unplaced(captures)) if (!holds(captures, joiner, capture.page)) capture.box = joiner;
  const donors = live.filter((box) => box !== joiner);
  for (let next = nextToMove(captures, joiner, donors); next; next = nextToMove(captures, joiner, donors)) next.box = joiner;
}
