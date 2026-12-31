/**
 * `fleet trial wait|told|keep|idle` ON THE CONTROL PLANE (A11-1092). A ticket that waits for a box registers the wait, and the answer holds the questions that
 * nobody has been told yet; whoever delivers one says so with `told`; the holder answers by submitting a job for the box or with `keep`; `idle` only reads.
 * A NOTICE (A11-1159, `notices.ts`) tells a holder that a queued job could use its idle box, and ends nothing: `wait` hands the untold ones out with the asks,
 * `wait --notices` alone, and `told` takes their IDs. `trial-end-next` and `trial-end-done` are for the program that puts an overdue box back (`end-idle.ts`): the first books the box, the second says how the
 * deploy went. `docs/fleet-jobs.md`, "Keeping a trial box you are not using", says it for the one who is asked.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { parseDuration } from "../fleet-jobs/duration.ts";
import { parseOwner } from "../fleet-jobs/trial.ts";
import { TRIAL_ENDED, closeLapsed, decide, endHolder, isEndLeaseOn, liveKeeps, liveWaits } from "./decide.ts";
import type { Decision, Inputs, TrialBox } from "./decide.ts";
import { deployLeaseTtlMs } from "../fleet-leases/deploy-lease.ts";
import { isOwnNvdaOnly, putBackCommands } from "../fleet-trials.ts";
import { settleNotices, starvedJobs } from "./notices.ts";
import type { StarvedJob } from "./notices.ts";
import { readInputs, sourcesHere } from "./inputs.ts";
import type { Sources } from "./inputs.ts";
import { ANSWER_MS } from "../fleet-trials.ts";
import type { TrialIdleRead, TrialsRead } from "../fleet-trials.ts";
import { closeAsks, WaitStore, waitsPathFromEnv } from "./store.ts";
import { readTrialsHere } from "../fleet-trials-here.ts";
import type { Ask, ClosedNotice, Keep, Notice, Wait, WaitRecord, Want } from "./store.ts";

/** A wait that is not refreshed for this long lapses, so a run that died takes no box from anybody. */
export const WAIT_TTL_MS = 5 * 60_000;
export const MAX_KEEP_MS = 8 * 3_600_000;
export const MAX_REASON = 200;
/** How long `end-idle.ts` waits for its `fleet:deploy`: the gates, then the 30 min the deploy follows its own play. */
export const END_DEPLOY_MS = 45 * 60_000;
/** The put-back's lease outlasts the program that holds it, so a box is never free under a play still being watched. */
export const END_LEASE_MS = deployLeaseTtlMs(END_DEPLOY_MS);
export const END_OUTCOMES = ["ok", "failed", "not-started"] as const;
export type EndOutcome = (typeof END_OUTCOMES)[number];

export type TrialDeps = Sources & {
  waits: WaitStore;
  /** The names the inventory declares, to check a named box against. */
  known: () => string[];
  /** The trial records alone, which is all `keep` needs: a holder's answer must not wait on records that say nothing about it. */
  trials: () => TrialsRead;
  now: () => number;
  newId?: () => string;
};

export type AskOut = { id: string; holder: string; box: string; idleSince: string; waiting: string[]; openedAt: string; toldAt: string | null; text: string };
/** A notice as it is handed out: `id`, `holder` and `text` are what the board reads of an ask too, so it delivers both alike (A11-1159). */
export type NoticeOut = {
  id: string; holder: string; boxes: { box: string; idleSince: string }[]; jobs: { id: string; label: string }[]; openedAt: string; toldAt: string | null; text: string;
};
export type NoticesAnswer = { asks: NoticeOut[]; unread: string | null };
export type WaitAnswer = { ticket: string; waiting: boolean; free: string[] | null; asks: (AskOut | NoticeOut)[]; unread: string | null };
export type ToldAnswer = { id: string; toldAt: string };
export type EndNextAnswer = { end: { box: string; holder: string; ask: string } | null; unread: string | null };
export type EndDoneAnswer = { box: string; outcome: EndOutcome };
export type KeepAnswer = { box: string; holder: string; until: string; reason: string };

/** A trial box as `idle` answers it. `ask` is `none`, `not told yet`, `told <time>`, `ending` or `could not be ended`. */
export type IdleBox = {
  box: string; holder: string; idleSince: string | null; waiting: string[];
  ask: string; askId: string | null; askReason: string | null; keptUntil: string | null; keptReason: string | null;
  waitingJobs?: { id: string; label: string }[];
  notice?: string;
};
export type IdleAnswer = {
  at: string;
  /** Why the boxes could not be told, and then `boxes` is null. */
  unread: string | null;
  boxes: IdleBox[] | null;
  waits: { ticket: string; want: Want; since: string }[];
  history: Record<string, unknown>[];
  /** The open notices and those that have closed (A11-1159). */
  notices: Record<string, unknown>[];
  noticeHistory: Record<string, unknown>[];
  /** Each queued job that has no box, with every idle trial box it could have; absent when the boxes could not be told. */
  starved?: { id: string; label: string; boxes: { box: string; holder: string; idleSince: string }[] }[];
};

export type Answer<T> = { value: T } | { refusal: string };

const iso = (ms: number): string => new Date(ms).toISOString();
const newAskId = (): string => `ta-${randomBytes(4).toString("hex")}`;
const NOTICE_PREFIX = "tn-";
const newNoticeId = (): string => `${NOTICE_PREFIX}${randomBytes(4).toString("hex")}`;

/** What the holder is told: all of it, so that whoever delivers it adds nothing. */
export function askText(ask: Ask, now: number): string {
  const minutes = Math.floor((now - ask.idleSince) / 60_000);
  const waits = `${ask.waiting.join(", ")} ${ask.waiting.length === 1 ? "waits" : "wait"} for a box`;
  return `${ask.box}, on your trial (${ask.holder}), has been idle since ${iso(ask.idleSince)} (${minutes} min), and ${waits}. `
    + `If within ${ANSWER_MS / 60_000} minutes of this message you submit no job for the box and do not keep it, your trial on it may be ended and the box put back to production. `
    + `To keep it: fleet trial keep ${ask.box} --label ${ask.holder} --for 1h --reason "<why you need it>"`;
}

/** What a holder is told of its idle boxes: one line, and complete (A11-1159). */
export function noticeText(notice: Notice, trials: Inputs["fleet"]["trials"], now: number): string {
  const boxes = notice.boxes.map((entry) => `${entry.box} (${Math.floor((now - entry.idleSince) / 60_000)} min)`).join(", ");
  const jobs = notice.jobs.map(({ id, label }) => `${id} (${label})`).join(", ");
  const waits = notice.jobs.length === 1 ? `Job ${jobs} is queued and has no box it can use` : `Jobs ${jobs} are queued and have no box they can use`;
  const [these, them] = notice.boxes.length === 1 ? ["this box", "it"] : ["these boxes", "them"];
  const carried = notice.boxes.map(({ box }) => ({ box, ownNvda: trials.find((trial) => trial.box === box)?.ownNvda }));
  return `Idle on your trial (${notice.holder}): ${boxes}. ${waits}. If you are done with ${these}, put ${them} back, in a checkout of control: `
    + `${putBackCommands(notice.holder, carried).join(" and ")}. A box that is asleep is woken first: pnpm run fleet:wake -- ${notice.boxes.map(({ box }) => box).join(" ")}. `
    + `Nothing is put back unless you do it. `
    + `If you still need one: fleet trial keep <box> --label ${notice.holder} --for 1h --reason "<why>"`;
}

const untoldOut = (record: WaitRecord, trials: Inputs["fleet"]["trials"], now: number): NoticeOut[] =>
  (record.notices ?? []).filter((notice) => notice.toldAt === null).map((notice) => ({
    id: notice.id, holder: notice.holder, boxes: notice.boxes.map(({ box, idleSince }) => ({ box, idleSince: iso(idleSince) })), jobs: notice.jobs,
    openedAt: iso(notice.openedAt), toldAt: null, text: noticeText(notice, trials, now),
  }));

const askOut = (ask: Ask, now: number): AskOut => ({
  id: ask.id, holder: ask.holder, box: ask.box, idleSince: iso(ask.idleSince), waiting: ask.waiting, openedAt: iso(ask.openedAt),
  toldAt: ask.toldAt === null ? null : iso(ask.toldAt), text: askText(ask, now),
});

const ticketOf = (label: string | undefined): { ticket: string } | { refusal: string } => {
  const parsed = parseOwner(label);
  return "refusal" in parsed ? { refusal: `--label is required, as the ticket key, e.g. A11-731: ${JSON.stringify(label ?? "")} is not one` } : { ticket: parsed.owner };
};

/** The first of `names` the inventory does not have, in words, or null. */
function unknownBoxes(names: string[], known: () => string[]): string | null {
  let declared: string[];
  try { declared = known(); } catch (error) { return `the inventory could not be read to check the box names: ${(error as Error).message}`; }
  const unknown = names.filter((name) => !declared.includes(name));
  return unknown.length ? `not boxes in the inventory: ${unknown.join(", ")}` : null;
}

function wantOf({ boxes, box }: { boxes?: string; box?: string }, known: () => string[]): Want | { refusal: string } {
  if (boxes !== undefined) {
    return /^[0-9]+$/.test(boxes) && Number(boxes) >= 1 ? { count: Number(boxes) } : { refusal: "--boxes is a whole number of boxes, at least 1" };
  }
  const names = [...new Set(box!.split(",").map((name) => name.trim()).filter(Boolean))];
  if (!names.length) return { refusal: "--box is box names separated by commas" };
  const why = unknownBoxes(names, known);
  return why ? { refusal: why } : { boxes: names };
}

/** The wait registered or refreshed (`want`), or ended (null). A refresh keeps the time it began, unless it had lapsed. */
function withWait(record: WaitRecord, ticket: string, want: Want | null, now: number): WaitRecord {
  const since = liveWaits(record, now).find((wait) => wait.ticket === ticket)?.since ?? now;
  const others = record.waits.filter((wait) => wait.ticket !== ticket);
  const wait: Wait[] = want === null ? [] : [{ ticket, want, since, expiresAt: now + WAIT_TTL_MS }];
  return { ...record, waits: [...others, ...wait] };
}

function inputsOrWhy(deps: TrialDeps): { inputs: Inputs } | { unread: string } {
  try { return { inputs: readInputs(deps) }; } catch (error) { return { unread: (error as Error).message }; }
}

/** The decision over the asks, then the notices brought up to date over the record it leaves. */
function decideAndSettle(deps: TrialDeps, inputs: Inputs, before: WaitRecord, now: number): Decision {
  const decision = decide(inputs, before, { now, newId: deps.newId ?? newAskId });
  return { ...decision, record: settleNotices(inputs, decision.record, { now, newId: newNoticeId }) };
}

/**
 * One pass: the change to the waits, then the decision over what could be read, all under the waits' lock, so that no answer given in between is decided over.
 * When something could not be read, the wait is still recorded, no ask is opened, and none is handed out.
 */
function pass(deps: TrialDeps, ticket: string, want: Want | null): WaitAnswer {
  // The inventory is asked over the network and kept for the process, so it is asked before the lock is taken. Its failure is met again under it.
  try { deps.known(); } catch { /* said by the read below */ }
  return deps.waits.change<WaitAnswer>((before) => {
    const read = inputsOrWhy(deps);
    const now = deps.now();
    const changed = withWait(closeLapsed(before, now), ticket, want, now);
    const answer = { ticket, waiting: want !== null };
    if ("unread" in read) return { record: changed, answer: { ...answer, free: null, asks: [], unread: read.unread } };
    const { record, wanted, free } = decideAndSettle(deps, read.inputs, changed, now);
    const untold = record.asks.filter((ask) => wanted.has(ask.box) && ask.toldAt === null && ask.endingSince === null && ask.failed === null);
    return { record, answer: { ...answer, free: want === null ? null : free.get(ticket) ?? [], asks: [...untold.map((ask) => askOut(ask, now)), ...untoldOut(record, read.inputs.fleet.trials, now)], unread: null } };
  });
}

/** One pass that registers no wait, and every notice nobody has been told (A11-1159). */
function noticesPass(deps: TrialDeps): NoticesAnswer {
  try { deps.known(); } catch { /* said by the read below */ }
  return deps.waits.change<NoticesAnswer>((before) => {
    const read = inputsOrWhy(deps);
    if ("unread" in read) return { record: null, answer: { asks: [], unread: read.unread } };
    const now = deps.now();
    const { record } = decideAndSettle(deps, read.inputs, closeLapsed(before, now), now);
    return { record, answer: { asks: untoldOut(record, read.inputs.fleet.trials, now), unread: null } };
  });
}

export function trialWait(args: string[], deps: TrialDeps): Answer<WaitAnswer | NoticesAnswer> {
  const { values } = parseArgs({ args, strict: true, options: { label: { type: "string" }, boxes: { type: "string" }, box: { type: "string" }, stop: { type: "boolean" }, notices: { type: "boolean" } } });
  if (values.notices) return Object.keys(values).length === 1 ? { value: noticesPass(deps) } : { refusal: "fleet trial wait --notices takes no other option" };
  const ticket = ticketOf(values.label);
  if ("refusal" in ticket) return ticket;
  if ([values.boxes !== undefined, values.box !== undefined, values.stop === true].filter(Boolean).length !== 1) {
    return { refusal: "fleet trial wait takes one of --boxes <n>, --box <name,name> or --stop" };
  }
  const want = values.stop ? null : wantOf(values, deps.known);
  if (want !== null && "refusal" in want) return want;
  return { value: pass(deps, ticket.ticket, want) };
}

export function trialTold(args: string[], deps: TrialDeps): Answer<ToldAnswer> {
  const { positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: {} });
  if (positionals.length !== 1) return { refusal: "fleet trial told takes one ask id" };
  const [id] = positionals as [string];
  if (id.startsWith(NOTICE_PREFIX)) return noticeTold(id, deps);
  return deps.waits.change<Answer<ToldAnswer>>((record) => {
    const ask = record.asks.find((entry) => entry.id === id);
    if (!ask) return { record: null, answer: { refusal: `no open ask ${JSON.stringify(id)}: it was answered, or the box is no longer wanted` } };
    const toldAt = ask.toldAt ?? deps.now();
    const told = ask.toldAt === null ? { ...record, asks: record.asks.map((entry) => entry.id === id ? { ...entry, toldAt } : entry) } : null;
    return { record: told, answer: { value: { id, toldAt: iso(toldAt) } } };
  });
}

function noticeTold(id: string, deps: TrialDeps): Answer<ToldAnswer> {
  return deps.waits.change<Answer<ToldAnswer>>((record) => {
    const notice = record.notices?.find((entry) => entry.id === id);
    if (!notice) return { record: null, answer: { refusal: `no open notice ${JSON.stringify(id)}: its boxes are no longer idle, or nothing waits for them` } };
    const toldAt = notice.toldAt ?? deps.now();
    const told = notice.toldAt === null ? { ...record, notices: record.notices!.map((entry) => entry.id === id ? { ...entry, toldAt } : entry) } : null;
    return { record: told, answer: { value: { id, toldAt: iso(toldAt) } } };
  });
}

type KeepRequest = { box: string; ticket: string; ms: number; reason: string };

function keepRequest(args: string[]): KeepRequest | { refusal: string } {
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: { label: { type: "string" }, for: { type: "string" }, reason: { type: "string" } } });
  if (positionals.length !== 1) return { refusal: "fleet trial keep takes one box name" };
  const ticket = ticketOf(values.label);
  if ("refusal" in ticket) return ticket;
  const reason = (values.reason ?? "").trim();
  if (!reason || reason.length > MAX_REASON || /[\r\n]/.test(reason)) return { refusal: `--reason is required: why the box is kept, one line of at most ${MAX_REASON} characters` };
  const duration = parseDuration(values.for ?? "");
  if ("refusal" in duration) return { refusal: `--for is required: ${duration.refusal}` };
  if (duration.ms > MAX_KEEP_MS) return { refusal: `--for is at most ${MAX_KEEP_MS / 3_600_000}h; keep the box again when that has passed` };
  const [box] = positionals as [string];
  return { box, ticket: ticket.ticket, ms: duration.ms, reason };
}

export function trialKeep(args: string[], deps: TrialDeps): Answer<KeepAnswer> {
  const request = keepRequest(args);
  if ("refusal" in request) return request;
  const { box, ticket, ms, reason } = request;
  const trials = deps.trials();
  if ("unreadable" in trials) return { refusal: trials.unreadable };
  const trial = trials.records.find((entry) => entry.box === box);
  if (trial?.owner !== ticket) return { refusal: trial ? `${box} is on ${trial.owner}'s trial, not ${ticket}'s` : `${box} is on no trial` };
  return deps.waits.change<Answer<KeepAnswer>>((record) => {
    const now = deps.now();
    const ask = record.asks.find((entry) => entry.box === box);
    if (ask && ask.endingSince !== null) return { record: null, answer: { refusal: `${box} is already being put back` } };
    // One that could not be put back stays shown: the box still wants somebody to look at it.
    const answered = new Map(ask && ask.failed === null ? [[ask.id, "the holder keeps the box"]] : []);
    const keep: Keep = { box, holder: ticket, until: now + ms, reason, at: now };
    const next = closeAsks({ ...record, keeps: [...record.keeps.filter((entry) => entry.box !== box), keep] }, answered, now);
    return { record: next, answer: { value: { box, holder: ticket, until: iso(keep.until), reason } } };
  });
}

const withAsk = (record: WaitRecord, id: string, change: Partial<Ask>): WaitRecord =>
  ({ ...record, asks: record.asks.map((ask) => ask.id === id ? { ...ask, ...change } : ask) });

const CUT_OFF = "the put-back was cut off before it said how it went, and the box's trial record is still there";

/** A put-back whose lease has lapsed reported nothing. One whose trial record has gone is closed as ended by the decision, before this mark is read. */
function cutOff(record: WaitRecord, ledger: Inputs["ledger"], now: number): WaitRecord {
  const held = new Set(ledger.leases.map((lease) => lease.id));
  const lost = record.asks.filter((ask) => ask.endingSince !== null && !held.has(endHolder(ask)));
  return lost.reduce((next, ask) => withAsk(next, ask.id, { endingSince: null, failed: { at: now, reason: CUT_OFF } }), record);
}

const namedInQueue = (ledger: Inputs["ledger"], box: string): boolean =>
  ledger.queue.some((waiter) => waiter.kind === "capture" && "named" in waiter.want && waiter.want.named.includes(box));

/**
 * The box's `maintain` lease, then EVERYTHING READ AGAIN: a job that came between the decision and the lease keeps the box, and the lease is let go. The lease
 * stays only with a record that says the box is being put back. A job in the queue that names it, whose request is not written yet, waits for the next pass.
 */
function bookEnding(deps: TrialDeps, record: WaitRecord, box: string, now: number): { record: WaitRecord; booked: Ask | null } {
  const ask = record.asks.find((entry) => entry.box === box)!;
  const id = endHolder(ask);
  const took = deps.ledger.tryTake({ id, holder: id, kind: "maintain", label: ask.holder, boxes: [box], ttlMs: END_LEASE_MS });
  // One that cannot be booked goes behind the other overdue boxes, and says why.
  const passedOver = (current: WaitRecord, reason: string) => ({ record: withAsk(current, ask.id, { notStarted: { at: now, reason: reason.slice(0, MAX_REASON) } }), booked: null });
  if (!took.taken) return passedOver(record, took.reason);
  let booked: Ask | null = null;
  try {
    const read = inputsOrWhy(deps);
    if ("unread" in read) return { record, booked: null };
    const ledger = { ...read.inputs.ledger, leases: read.inputs.ledger.leases.filter((lease) => lease.id !== id) };
    const second = decide({ ...read.inputs, ledger }, record, { now, newId: deps.newId ?? newAskId });
    if (second.endable !== box) return { record: second.record, booked: null };
    if (namedInQueue(ledger, box)) return passedOver(second.record, "a job in the queue names the box");
    booked = second.record.asks.find((entry) => entry.box === box)!;
    return { record: withAsk(second.record, booked.id, { endingSince: now, notStarted: undefined }), booked };
  } finally {
    if (booked === null) deps.ledger.releaseAll(id);
  }
}

/** One pass of the put-back: the decision is recorded, and at most one overdue box is booked for its trial to end. */
function endNext(deps: TrialDeps): EndNextAnswer {
  try { deps.known(); } catch { /* said by the read below */ }
  return deps.waits.change<EndNextAnswer>((before) => {
    const read = inputsOrWhy(deps);
    if ("unread" in read) return { record: null, answer: { end: null, unread: read.unread } };
    const now = deps.now();
    const standing = closeLapsed(cutOff(before, read.inputs.ledger, now), now);
    const { record, endable } = decideAndSettle(deps, read.inputs, standing, now);
    if (endable === null) return { record, answer: { end: null, unread: null } };
    const { record: after, booked } = bookEnding(deps, record, endable, now);
    return { record: after, answer: { end: booked && { box: endable, holder: booked.holder, ask: booked.id }, unread: null } };
  });
}

export function trialEndNext(args: string[], deps: TrialDeps): Answer<EndNextAnswer> {
  parseArgs({ args, strict: true, allowPositionals: false, options: {} });
  return { value: endNext(deps) };
}

/**
 * The record after a put-back of `box` ended as `outcome`. A deploy that ended well over a trial record that is still there did not put the box back. One
 * that failed is not tried again for this box; one refused before its play changed nothing, and is.
 */
type Report = { outcome: EndOutcome; reason: string };

function ended(record: WaitRecord, ask: Ask, { outcome, reason }: Report, { trialStands, now }: { trialStands: boolean; now: number }): WaitRecord {
  if (outcome === "not-started") return withAsk(record, ask.id, { endingSince: null, notStarted: { at: now, reason } });
  if (outcome === "ok" && !trialStands) return closeAsks(record, new Map([[ask.id, TRIAL_ENDED]]), now);
  const why = outcome === "ok" ? "the deploy ended without error, but the box's trial record is still there" : reason;
  return withAsk(record, ask.id, { endingSince: null, failed: { at: now, reason: why } });
}

function releaseEndLeases(ledger: TrialDeps["ledger"], box: string): void {
  const live = ledger.live();
  if (live.ok) for (const lease of live.ledger.leases.filter((entry) => isEndLeaseOn(entry, box))) ledger.releaseAll(lease.id);
}

export function trialEndDone(args: string[], deps: TrialDeps): Answer<EndDoneAnswer> {
  const { positionals } = parseArgs({ args, strict: true, allowPositionals: true, options: {} });
  const [box, outcome, reason = ""] = positionals as [string?, EndOutcome?, string?];
  if (!box || !outcome || !END_OUTCOMES.includes(outcome) || positionals.length > 3) return { refusal: `usage: trial-end-done <box> ${END_OUTCOMES.join("|")} [reason]` };
  if (outcome !== "ok" && (!reason.trim() || reason.length > MAX_REASON)) return { refusal: `a ${outcome} put-back has a reason, of at most ${MAX_REASON} characters` };
  const trials = deps.trials();
  if ("unreadable" in trials) return { refusal: trials.unreadable };
  return deps.waits.change<Answer<EndDoneAnswer>>((record) => {
    // The ask may be gone: the deploy clears the trial record before it ends, and a wait refreshed then closes it.
    const ask = record.asks.find((entry) => entry.box === box && entry.endingSince !== null);
    // A record of our own NVDA alone outlives the worker's trial, with its start.
    const trialStands = ask !== undefined && trials.records.filter((entry) => !isOwnNvdaOnly(entry)).some((entry) => entry.box === box && entry.startedAt === ask.trialStartedAt);
    const next = ask ? ended(record, ask, { outcome, reason: reason.trim() }, { trialStands, now: deps.now() }) : null;
    releaseEndLeases(deps.ledger, box);
    return { record: next, answer: { value: { box, outcome } } };
  });
}

function askState(ask: Ask | undefined): string {
  if (!ask) return "none";
  if (ask.failed) return "could not be ended";
  if (ask.endingSince !== null) return "ending";
  return ask.toldAt === null ? "not told yet" : `told ${iso(ask.toldAt)}`;
}

/** The queued jobs that could use this box, and how the notice that names it stands. */
function noticeFields(box: string, starved: StarvedJob[], notices: Notice[]): Pick<IdleBox, "waitingJobs" | "notice"> {
  const jobs = starved.filter((job) => job.boxes.some((entry) => entry.box === box)).map(({ id, label }) => ({ id, label }));
  const notice = notices.find((entry) => entry.boxes.some((named) => named.box === box && !named.ended));
  const stands = notice && (notice.toldAt === null ? "not told yet" : `told ${iso(notice.toldAt)}`);
  return { ...(jobs.length ? { waitingJobs: jobs } : {}), ...(stands ? { notice: stands } : {}) };
}

/** A notice with its times in words. */
const noticeOutWords = (entry: Notice | ClosedNotice): Record<string, unknown> => ({
  ...entry, boxes: entry.boxes.map((box) => ({ ...box, idleSince: iso(box.idleSince) })), openedAt: iso(entry.openedAt),
  toldAt: entry.toldAt === null ? null : iso(entry.toldAt), ...("closedAt" in entry ? { closedAt: iso(entry.closedAt) } : {}),
});

const starvedOut = (starved: StarvedJob[]): NonNullable<IdleAnswer["starved"]> =>
  starved.map(({ id, label, boxes }) => ({ id, label, boxes: boxes.map(({ box, holder, idleSince }) => ({ box, holder, idleSince: iso(idleSince) })) }));

function idleBox({ box, holder, idleSince, waiting }: TrialBox, asks: Ask[], keeps: Keep[]): IdleBox {
  const ask = idleSince === null ? undefined : asks.find((entry) => entry.box === box && entry.holder === holder);
  const keep = keeps.find((entry) => entry.box === box);
  return {
    box, holder, idleSince: idleSince === null ? null : iso(idleSince), waiting: ask ? ask.waiting : waiting,
    ask: askState(ask), askId: ask?.id ?? null, askReason: ask?.failed?.reason ?? ask?.notStarted?.reason ?? null,
    keptUntil: keep ? iso(keep.until) : null, keptReason: keep?.reason ?? null,
  };
}

/** The history with its times in words a person and a verifier read. */
const historyOut = (record: WaitRecord): IdleAnswer["history"] => record.history.map((entry) => ({
  ...entry, idleSince: iso(entry.idleSince), waitingSince: iso(entry.waitingSince), openedAt: iso(entry.openedAt), closedAt: iso(entry.closedAt),
  toldAt: entry.toldAt === null ? null : iso(entry.toldAt), endingSince: entry.endingSince === null ? null : iso(entry.endingSince),
}));

/** What the fleet's figures say of the trials (`fleet-figures/figures.ts`): no ticket key is in it. */
export type TrialFigures = {
  boxes: { box: string; idleSeconds: number | null; kept: boolean }[];
  waiting: number;
  /** The idle minutes, added up, of the trial boxes a queued job with no box could have (A11-1159). */
  idleMinutesWhileJobWaits: number;
};

function idleMinutesOf(starved: StarvedJob[], now: number): number {
  const idleSince = new Map(starved.flatMap((job) => job.boxes.map((box) => [box.box, box.idleSince] as const)));
  return [...idleSince.values()].reduce((sum, since) => sum + Math.max(0, Math.floor((now - since) / 60_000)), 0);
}

/** Null when the waits or the fleet could not be read, so that no figure reads as zero. */
export function trialFigures(deps: TrialDeps): TrialFigures | null {
  const now = deps.now();
  const stored = deps.waits.read();
  const read = inputsOrWhy(deps);
  if (!stored.ok || "unread" in read) return null;
  const record = closeLapsed(stored.record, now);
  const { boxes, free } = decide(read.inputs, record, { now, newId: newAskId });
  const kept = new Set(liveKeeps(record, read.inputs.fleet.trials, now).map((keep) => keep.box));
  const waiting = liveWaits(record, now).filter(({ ticket, want }) => (free.get(ticket)?.length ?? 0) < ("count" in want ? want.count : want.boxes.length));
  return {
    boxes: boxes.map(({ box, idleSince }) => ({ box, idleSeconds: idleSince === null ? null : Math.max(0, Math.round((now - idleSince) / 1000)), kept: kept.has(box) })),
    waiting: waiting.length,
    idleMinutesWhileJobWaits: idleMinutesOf(starvedJobs(read.inputs, record, now), now),
  };
}

/** `fleet trial idle`: the trial boxes, since when each is idle, who waits and how each question stands. It writes nothing. */
export function idleAnswer(deps: TrialDeps): IdleAnswer {
  const now = deps.now();
  const stored = deps.waits.read();
  if (!stored.ok) return { at: iso(now), unread: stored.reason, boxes: null, waits: [], history: [], notices: [], noticeHistory: [] };
  const record = closeLapsed(stored.record, now);
  const answer = {
    at: iso(now),
    waits: liveWaits(record, now).map(({ ticket, want, since }) => ({ ticket, want, since: iso(since) })),
    history: historyOut(stored.record),
    notices: (record.notices ?? []).map(noticeOutWords),
    noticeHistory: (record.noticeHistory ?? []).map(noticeOutWords),
  };
  const read = inputsOrWhy(deps);
  if ("unread" in read) return { ...answer, unread: read.unread, boxes: null };
  const decision = decide(read.inputs, record, { now, newId: newAskId });
  const keeps = liveKeeps(record, read.inputs.fleet.trials, now);
  // Shown are the asks on record that the decision lets stand: not one it would only now open, and not one that waits, unused, for a wait to lack its box again.
  const onRecord = new Set(record.asks.map((ask) => ask.id));
  const shown = decision.record.asks.filter((ask) => onRecord.has(ask.id) && (decision.wanted.has(ask.box) || ask.failed !== null));
  const starved = starvedJobs(read.inputs, record, now);
  const boxes = decision.boxes.map((box) => ({ ...idleBox(box, shown, keeps), ...(box.idleSince === null ? {} : noticeFields(box.box, starved, record.notices ?? [])) }));
  return { ...answer, unread: null, boxes, starved: starvedOut(starved) };
}

export function trialIdle(args: string[], deps: TrialDeps): Answer<IdleAnswer> {
  parseArgs({ args, strict: true, allowPositionals: false, options: {} });
  return { value: idleAnswer(deps) };
}

/** The same reading for a status that runs on the control plane itself (`fleet status`). */
export function idleReadHere(env: NodeJS.ProcessEnv = process.env): TrialIdleRead {
  const sources = sourcesHere(env);
  const answer = idleAnswer({ ...sources, waits: new WaitStore(waitsPathFromEnv(env)), known: () => sources.idleFleet().boxes.map((box) => box.name),
    trials: () => readTrialsHere(env.A11Y_FLEET_TRIALS_FILE), now: Date.now });
  return answer.boxes === null ? { unread: answer.unread! } : { boxes: answer.boxes };
}
