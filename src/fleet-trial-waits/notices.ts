/**
 * WHICH QUEUED JOBS HAVE NO BOX WHILE TRIAL BOXES STAND IDLE, AND WHAT EACH HOLDER IS TOLD (A11-1159). PURE, like `decide.ts`, and it takes the same inputs.
 *
 * A NOTICE is not an ask: it tells a holder which of its trial boxes are idle and which job waits, and it ENDS NOTHING. It is kept in lists of its own, which
 * `endableBox` never reads.
 *
 * A job is STARVED when it is queued, has a live entry in the ledger's queue, captures pages or cases without `--trial`, names no boxes, and fewer boxes are
 * free for it than it needs to start: one, or its whole count when it does not start on any box (`startsOnAny`). A box it COULD HAVE is an idle, working trial box of another ticket that
 * nobody keeps and that the service would give it without the box's trial record.
 *
 * One notice per holder names all such boxes idle for more than `IDLE_NOTICE_AFTER_MS` and all such jobs. Until it is told, each pass brings it up to date.
 * Once told it is frozen, and no box in it is named again until that idle spell ends: the box is used, its trial ends or is replaced, or its holder keeps it.
 */
import { holderOf } from "../fleet-jobs/claims.ts";
import { wouldBeGiven } from "../fleet-jobs/idle-boxes.ts";
import { startsOnAny } from "../fleet-jobs/partial-start.ts";
import { askedBoxes, isFactsJob } from "../fleet-jobs/types.ts";
import { liveKeeps, seenBoxes } from "./decide.ts";
import type { Inputs, Job, Seen } from "./decide.ts";
import { HISTORY_MS } from "./store.ts";
import type { Notice, NoticeBox, WaitRecord } from "./store.ts";

/** How long a trial box is idle before its holder is told that a job could use it. */
export const IDLE_NOTICE_AFTER_MS = 10 * 60_000;

export type StarvedBox = { box: string; holder: string; idleSince: number; trialStartedAt: string };
export type StarvedJob = { id: string; label: string; boxes: StarvedBox[] };

const byName = (a: { box: string }, b: { box: string }): number => a.box.localeCompare(b.box, "en", { numeric: true });

/** Queued, still in line, and able to take whichever box is free. */
const isQueuedForAnyBox = ({ id, request, state, cancelled }: Job, { ledger }: Inputs): boolean => state === null && !cancelled
  && !isFactsJob(request) && request.trial === undefined && request.boxes.kind !== "named" && ledger.queue.some((waiter) => waiter.holder === holderOf(id));

/** A `--same-box-as` job goes only where the other job's captures were, whatever its request's `boxes` copied (A11-1119). */
function placedOn({ request }: Job, box: string, { jobs }: Inputs): boolean {
  if (request.sameBoxAs === undefined) return true;
  return jobs.find((job) => job.id === request.sameBoxAs)?.state?.captures.some((capture) => capture.box === box) ?? false;
}

function hasTooFewFreeBoxes(job: Job, inputs: Inputs): boolean {
  const leased = new Set(inputs.ledger.leases.filter((lease) => lease.kind !== "read").flatMap((lease) => lease.boxes));
  const working = new Set(inputs.boxes.filter((box) => box.out === null).map((box) => box.box));
  const free = inputs.fleet.boxes.filter((box) => working.has(box.name) && !leased.has(box.name) && placedOn(job, box.name, inputs) && wouldBeGiven(job.request, box, inputs.fleet));
  // What does not start on any box (`--all-at-once`, `--each-box`, `--idle-before`, cases) needs its whole count; a `ready` job asks for none.
  const needed = startsOnAny(job.request) ? 1 : askedBoxes(job.request.boxes) ?? 1;
  return free.length < needed;
}

/** Whether the job would be given the box if it were on no trial and, as a put-back leaves it, did not differ from the manifest. */
function wouldTake(job: Job, name: string, inputs: Inputs): boolean {
  const box = inputs.fleet.boxes.find((entry) => entry.name === name)!;
  const drifting = { ...inputs.fleet.drifting };
  delete drifting[name];
  const putBack = { ...inputs.fleet, drifting, trials: inputs.fleet.trials.filter((trial) => trial.box !== name) };
  return placedOn(job, name, inputs) && wouldBeGiven(job.request, box, putBack);
}

/** Every starved job, with each idle trial box it could have, however long that box has been idle. */
export function starvedJobs(inputs: Inputs, record: WaitRecord, now: number): StarvedJob[] {
  const working = new Set(inputs.boxes.filter((box) => box.out === null).map((box) => box.box));
  const kept = new Set(liveKeeps(record, inputs.fleet.trials, now).map((keep) => keep.box));
  const ending = new Set(record.asks.filter((ask) => ask.endingSince !== null).map((ask) => ask.box));
  const idle = seenBoxes(inputs, record, now).filter(({ trial, busy }) => !busy && working.has(trial.box) && !kept.has(trial.box) && !ending.has(trial.box));
  return inputs.jobs.filter((job) => isQueuedForAnyBox(job, inputs) && hasTooFewFreeBoxes(job, inputs)).flatMap((job): StarvedJob[] => {
    const boxes = idle.filter(({ trial }) => trial.owner !== job.request.label && wouldTake(job, trial.box, inputs))
      .map(({ trial, idleSince }): StarvedBox => ({ box: trial.box, holder: trial.owner, idleSince, trialStartedAt: trial.startedAt })).sort(byName);
    return boxes.length ? [{ id: job.id, label: job.request.label, boxes }] : [];
  });
}

/** Whether the idle spell a holder was told of is over. */
function spellEnded(entry: NoticeBox, holder: string, seen: Seen | undefined, kept: boolean): boolean {
  if (!seen || seen.trial.owner !== holder || seen.trial.startedAt !== entry.trialStartedAt) return true;
  return seen.busy || seen.idleSince > entry.idleSince || kept;
}

/** A told notice, with each box whose spell is over marked so. */
function marked(notice: Notice, seen: Seen[], kept: Set<string>): Notice {
  const boxes = notice.boxes.map((entry): NoticeBox => {
    const current = seen.find(({ trial }) => trial.box === entry.box);
    return entry.ended || spellEnded(entry, notice.holder, current, kept.has(entry.box)) ? { ...entry, ended: true } : entry;
  });
  return { ...notice, boxes };
}

/** What each holder may be told of now: its boxes idle long enough and the jobs that could use them. A box asked for, or in a notice already told, is left out. */
function tellable(starved: StarvedJob[], told: Notice[], record: WaitRecord, now: number): Map<string, Pick<Notice, "boxes" | "jobs">> {
  const spoken = new Set([...record.asks.map((ask) => ask.box), ...told.flatMap((notice) => notice.boxes.filter((box) => !box.ended).map((box) => box.box))]);
  const found = new Map<string, Pick<Notice, "boxes" | "jobs">>();
  for (const job of starved) {
    for (const { box, holder, idleSince, trialStartedAt } of job.boxes) {
      if (spoken.has(box) || now - idleSince <= IDLE_NOTICE_AFTER_MS) continue;
      const entry = found.get(holder) ?? { boxes: [], jobs: [] };
      if (!entry.boxes.some((known) => known.box === box)) entry.boxes.push({ box, trialStartedAt, idleSince });
      if (!entry.jobs.some((known) => known.id === job.id)) entry.jobs.push({ id: job.id, label: job.label });
      found.set(holder, entry);
    }
  }
  for (const entry of found.values()) entry.boxes.sort(byName);
  return found;
}

/** The record with its notices brought up to date: told ones closed once every spell is over, untold ones rewritten, new ones opened. */
export function settleNotices(inputs: Inputs, record: WaitRecord, { now, newId }: { now: number; newId: () => string }): WaitRecord {
  const seen = seenBoxes(inputs, record, now);
  const kept = new Set(liveKeeps(record, inputs.fleet.trials, now).map((keep) => keep.box));
  const before = record.notices ?? [];
  const told = before.filter((notice) => notice.toldAt !== null).map((notice) => marked(notice, seen, kept));
  const open = tellable(starvedJobs(inputs, record, now), told, record, now);
  const untold = before.filter((notice) => notice.toldAt === null);
  const rewritten = untold.flatMap((notice) => open.has(notice.holder) ? [{ ...notice, ...open.get(notice.holder)! }] : []);
  const opened = [...open].filter(([holder]) => !untold.some((notice) => notice.holder === holder))
    .map(([holder, what]): Notice => ({ id: newId(), holder, ...what, openedAt: now, toldAt: null }));
  const isOver = (notice: Notice): boolean => notice.boxes.every((box) => box.ended);
  const closed = [
    ...told.filter(isOver).map((notice) => ({ ...notice, closedAt: now, outcome: "the idle spells of its boxes ended" })),
    ...untold.filter((notice) => !open.has(notice.holder)).map((notice) => ({ ...notice, closedAt: now, outcome: "nothing was left to tell of" })),
  ];
  return {
    ...record,
    notices: [...told.filter((notice) => !isOver(notice)), ...rewritten, ...opened],
    noticeHistory: [...(record.noticeHistory ?? []), ...closed].filter((entry) => now - entry.closedAt < HISTORY_MS),
  };
}
