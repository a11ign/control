/**
 * THE SAME BOX FOR THE SAME PAGE AS ANOTHER JOB (A11-1119). A job with `--same-box-as <job>` is a FOLLOWER of that job, its SOURCE: each of its captures
 * goes to the box that made the source's capture of the same page and pass, once that capture has ended and the box has no capture left to do for the
 * source. PURE apart from `sourceOf`, which reads the store. Nothing is remembered between two calls, so a restart loses nothing.
 */
import { UNPLACED } from "./plan.ts";
import { recordFile } from "./pages.ts";
import { isTerminal } from "./types.ts";
import type { JobStore } from "./store.ts";
import type { CaptureEntry, JobStateFile, Moved } from "./types.ts";

/** The source as it stands now. `state` is null while it is queued, and when it is gone or unreadable, which `ended` tells apart. */
export type Source = {
  id: string;
  /** The boxes it named; none for a count or `ready`, whose boxes are not known until it starts. */
  named: string[];
  state: JobStateFile | null;
  /** It will send nothing more. */
  ended: boolean;
};

export function sourceOf(store: JobStore, id: string): Source {
  const request = store.readRequest(id);
  const state = store.readState(id);
  const named = request?.ok && request.value.boxes.kind === "named" ? request.value.boxes.names : [];
  if (!request?.ok || (state && !state.ok)) return { id, named, state: null, ended: true };
  const value = state?.ok ? state.value : null;
  return { id, named, state: value, ended: value !== null && isTerminal(value.state) };
}

/** A follower's captures, none of them on a box yet. */
export const followerCaptures = (pages: string[], passes: number): CaptureEntry[] => pages.flatMap((page) =>
  Array.from({ length: passes }, (_, k) => ({ page, pass: k + 1, file: recordFile(page, k + 1), box: UNPLACED, status: "pending" as const })));

export type Dropped = { box: string; reason: string };
export type Follower = { captures: CaptureEntry[]; dropped: Dropped[] };

/** A capture that may go to `box` now; `moved` says why that is not the box that read it in the source. */
export type Placement = { entry: CaptureEntry; box: string; moved: Moved | null };

export type SameBox = {
  ready: Placement[];
  /** Every box that captures still waiting for one are to go to, as far as that is known. */
  wanted: string[];
  /** Set when captures wait and no box can come for them any more: why. */
  stranded: string | null;
};

const unfinished = (c: CaptureEntry): boolean => c.status === "pending" || c.status === "dispatched";
/** The source will not change this capture any more. */
const settled = (c: CaptureEntry): boolean => !unfinished(c);

/** The box that read this capture in the source: the one it was last sent to. A capture that was never sent was read by none. */
const readBy = (capture: CaptureEntry | undefined): string | null => capture?.startedAt !== undefined && capture.box !== UNPLACED ? capture.box : null;

const lostReasons = (source: Source, follower: Follower): Map<string, string> =>
  new Map([...(source.state?.dropped ?? []), ...follower.dropped].map((d) => [d.box, d.reason]));

/** The boxes a follower may use, but the lost ones: those its source has had and, when none of those is left, the others it named. */
function poolOf(source: Source, lost: Map<string, string>): string[] {
  const left = (boxes: string[]): string[] => boxes.filter((box) => !lost.has(box));
  const had = left(source.state?.boxes ?? []);
  return had.length ? had : left(source.named);
}

/** Why a capture does not go to the box that read it: that box is lost, or no box read it. */
function whyMoved(source: Source, was: CaptureEntry | undefined, lost: Map<string, string>): string {
  const box = was?.box;
  if (box && lost.has(box)) return `${box} dropped: ${lost.get(box)}`;
  return `${source.id} ended without sending it`;
}

/** The box with the least to do that has no other pass of the page, else the one with the least to do. */
function fallbackFor(entry: CaptureEntry, pool: string[], planned: Map<CaptureEntry, string>): string | undefined {
  const rivals = new Set([...planned].filter(([other]) => other !== entry && other.page === entry.page).map(([, box]) => box));
  const apart = pool.filter((box) => !rivals.has(box));
  const load = (box: string): number => [...planned].filter(([other, at]) => at === box && unfinished(other)).length;
  const from = apart.length ? apart : pool;
  return from.length ? from.reduce((best, box) => load(box) < load(best) ? box : best) : undefined;
}

type Moving = { entry: CaptureEntry; was: CaptureEntry | undefined };

type Planning = {
  source: Source;
  waiting: CaptureEntry[];
  theirs: Map<string, CaptureEntry>;
  lost: Map<string, string>;
  planned: Map<CaptureEntry, string>;
  wanted: Set<string>;
  place: (entry: CaptureEntry, box: string, moved: Moved | null) => void;
};

const keyOf = ({ page, pass }: CaptureEntry): string => `${pass} ${page}`;

/** Plan the captures that keep the box of the source's, and give back the ones that move. */
function planKept({ source, waiting, theirs, lost, planned, wanted, place }: Planning): Moving[] {
  const moving: Moving[] = [];
  for (const entry of waiting) {
    const was = theirs.get(keyOf(entry));
    const done = source.ended || (was !== undefined && settled(was));
    const box = done ? readBy(was) : was?.box;
    if (box && !lost.has(box)) {
      planned.set(entry, box);
      if (done) place(entry, box, null);
      else wanted.add(box);
    } else if (done) moving.push({ entry, was });
  }
  return moving;
}

export function sameBox(source: Source, follower: Follower): SameBox {
  const lost = lostReasons(source, follower);
  const pool = poolOf(source, lost);
  const theirs = new Map((source.state?.captures ?? []).map((c) => [keyOf(c), c]));
  const waiting = follower.captures.filter((c) => c.status === "pending" && c.box === UNPLACED);
  const planned = new Map<CaptureEntry, string>(follower.captures.filter((c) => c.box !== UNPLACED).map((c) => [c, c.box]));
  const wanted = new Set<string>(source.state || source.ended ? [] : waiting.length ? pool : []);
  const busy = (box: string): boolean => !source.ended && [...theirs.values()].some((c) => c.box === box && unfinished(c));
  const ready: Placement[] = [];
  const place = (entry: CaptureEntry, box: string, moved: Moved | null): void => {
    wanted.add(box);
    if (!busy(box)) ready.push({ entry, box, moved });
  };

  const moving = planKept({ source, waiting, theirs, lost, planned, wanted, place });
  let stranded: string | null = null;
  // What keeps its box is planned first, so that a capture that moves sees every box another pass of its page is to be on.
  for (const { entry, was } of moving) {
    const box = fallbackFor(entry, pool, planned);
    if (box === undefined) {
      if (source.ended) stranded = noBoxWords(source, lost);
      continue;
    }
    planned.set(entry, box);
    place(entry, box, { page: entry.page, pass: entry.pass, from: readBy(was), to: box, reason: whyMoved(source, was, lost) });
  }
  return { ready, wanted: [...wanted], stranded };
}

const noBoxWords = (source: Source, lost: Map<string, string>): string => lost.size
  ? [...lost].map(([box, reason]) => `${box}: ${reason}`).join("; ")
  : `${source.id} ended without a box`;

/** Put the captures on their boxes, and keep which of them are not on the box that read them in the source. Changes `state`. */
export function putOn(state: JobStateFile, placements: Placement[]): void {
  for (const { entry, box, moved } of placements) {
    entry.box = box;
    const others = (state.moved ?? []).filter((m) => m.page !== entry.page || m.pass !== entry.pass);
    if (moved) state.moved = [...others, moved];
    else if (state.moved) state.moved = others;
  }
  noteShared(state);
}

const SHARED = "no other box can come, so two passes of";

/** One line in `notes` for the pages that have two passes on one box, rewritten as they grow. */
function noteShared(state: JobStateFile): void {
  const placed = state.captures.filter((c) => c.box !== UNPLACED);
  const pages = new Set(placed.filter((c) => placed.some((o) => o !== c && o.page === c.page && o.box === c.box)).map((c) => c.page));
  if (!pages.size) return;
  state.notes = [...state.notes.filter((note) => !note.startsWith(SHARED)), `${SHARED} ${pages.size} ${pages.size === 1 ? "page" : "pages"} share a box`];
}

/** A box that leaves a follower hands its unsent captures back, to be placed by the rule again. */
export function takeBack(captures: CaptureEntry[], box: string): void {
  for (const capture of captures) if (capture.box === box && capture.status === "pending") capture.box = UNPLACED;
}
