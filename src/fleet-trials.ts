/**
 * WHO OWNS A TRIAL, AND SINCE WHEN (A11-731). A trial puts a candidate worker release on boxes before the manifest moves. Nothing recorded that a trial was
 * on a box, whose it was, or since when, so a trial whose ticket had finished was invisible until somebody wondered why a box was off the manifest
 * (A11-729 found boxes 12 and 16 like that 15 h later).
 *
 * The record is a control-plane file, one entry per box that took the release: the job store and the lease ledger live there too, and `fleet:status` already
 * makes one ssh to it. This file is the only place that spells its path and its shape. The reading and writing commands are built here and run over the
 * ssh the caller already has, so everything below is pure and tested on text.
 *
 * Ownership is read from fleet job activity under the owner's ticket key, because the control plane cannot read the tracker. A trial is OWNED while any of:
 * it started less than `OWNER_GRACE_MS` ago, the owner has a job queued or running, or the owner had a job end less than `OWNER_GRACE_MS` ago.
 *
 * WHAT A TRIAL EXCUSES (A11-835): a box on an owned trial differs from the manifest on purpose, so the difference its trial made is reported as the trial and
 * not as drift (`excuseTrials`). Only that difference, only while the trial is owned, and for at most `TRIAL_MAX_MS`.
 */

import { NVDA_FIELD, WORKER_CODE_FIELD } from "./fleet-jobs/trial.ts";
import { lastRunOf, readBackBoxes } from "./deploy-read-back.ts";
import { trialOutcome } from "./fleet-jobs/trial-recap.ts";

export const TRIALS_DIR = "/var/lib/a11y-fleet-trials";
export const TRIALS_PATH = `${TRIALS_DIR}/trials.json`;

/** How long a trial stays owned after its start or after its owner's last job ended, and how long it then stays unowned before `fleet:status` calls it orphaned. */
export const OWNER_GRACE_MS = 2 * 60 * 60 * 1000;

/** How long a trial may excuse a box, however busy its owner is. A new trial deploy writes a new record, and starts this again. */
export const TRIAL_MAX_MS = 48 * 60 * 60 * 1000;

export type TrialRecord = {
  box: string; owner: string; release: string; code: string; core: string; startedAt: string;
  /** The NVDA version `--trial-nvda` named, `null` when the trial named none. Absent on a record from before A11-835, which cannot say. */
  nvda?: string | null;
  /** The build of our own NVDA the box carries for this owner (A11-1094), as `ownNvdaBuild` words it. */
  ownNvda?: string;
};

/**
 * `release`, `code` and `core` of a box that carries our NVDA and no worker trial: it serves the manifest's worker. A word and not an empty string, because a
 * reader on an older version reads a record with an empty field as an unreadable file.
 */
export const NO_WORKER_TRIAL = "manifest";

/** Whether a record is only of our own NVDA: guidepup's is untouched, so such a box takes any job and a deploy has nothing to put back on it. */
export const isOwnNvdaOnly = (record: TrialRecord): boolean => record.ownNvda !== undefined && record.release === NO_WORKER_TRIAL;

/** The trials that keep a box from other tickets' jobs: every record but those of our own NVDA alone. */
export const workerTrialsOf = (read: TrialsRead): TrialsRead => "unreadable" in read ? read : { records: read.records.filter((record) => !isOwnNvdaOnly(record)) };

/** The trial file as read: its records, or why it could not be read. */
export type TrialsRead = { records: TrialRecord[] } | { unreadable: string };

/** The fields of a job `fleet job list --label <owner>` gives that ownership reads. */
export type OwnerJob = { state: string; submittedAt?: string | null; finishedAt?: string | null };

export type Ownership = {
  /** `null` when the owner's jobs could not be read: the status then says "owner unread", never "owned". */
  owned: boolean | null;
  /** When ownership lapsed (the latest of the times above, plus the grace), or null while owned or unread. */
  unownedSince: string | null;
  /** The last time the owner was seen working: the trial's start, or the end of its latest job, or now while a job is live. */
  lastSeen: string | null;
};

const isRecord = (value: unknown): value is TrialRecord => {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  const nvdaIsWhole = r.nvda === undefined || r.nvda === null || (typeof r.nvda === "string" && r.nvda !== "");
  const ownIsWhole = r.ownNvda === undefined || (typeof r.ownNvda === "string" && r.ownNvda !== "");
  return nvdaIsWhole && ownIsWhole && ["box", "owner", "release", "code", "core", "startedAt"].every((key) => typeof r[key] === "string" && r[key] !== "") && !Number.isNaN(Date.parse(r.startedAt as string));
};

/** The records a file holds. An absent file is none; text that is not a list of whole records is `unreadable`, never read as none. */
export function parseTrials(text: string): TrialsRead {
  if (text.trim() === "") return { records: [] };
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch (error) { return { unreadable: `${TRIALS_PATH} is not JSON (${(error as Error).message})` }; }
  if (!Array.isArray(parsed) || !parsed.every(isRecord)) return { unreadable: `${TRIALS_PATH} is not a list of { box, owner, release, code, core, startedAt }` };
  return { records: parsed };
}

/** The records with these boxes' entries replaced by the new ones (a box is on one trial at a time), in box order. */
export function withTrials(records: TrialRecord[], added: TrialRecord[]): TrialRecord[] {
  const boxes = new Set(added.map((record) => record.box));
  return [...records.filter((record) => !boxes.has(record.box)), ...added].sort((a, b) => a.box.localeCompare(b.box, "en", { numeric: true }));
}

/** The records without these boxes: a put-back removes each box that reads back on the manifest, so a partial one leaves exactly the boxes still on trial. */
export function withoutBoxes(records: TrialRecord[], boxes: string[]): TrialRecord[] {
  return records.filter((record) => !boxes.includes(record.box));
}

/** The boxes of `boxes` that another ticket than `owner` holds in a record that `held` accepts, as `<box> (<owner>)`. */
export function heldByOthers(records: TrialRecord[], boxes: string[], owner: string, held: (record: TrialRecord) => boolean = () => true): string[] {
  return records.filter((record) => boxes.includes(record.box) && record.owner !== owner && held(record)).map((record) => `${record.box} (${record.owner})`);
}

/** The records after our NVDA `build` is put on `boxes` for `owner`: the owner's worker trial on a box stands, and gains the build. */
export function withOwnNvda(records: TrialRecord[], { boxes, owner, build, startedAt }: { boxes: string[]; owner: string; build: string; startedAt: string }): TrialRecord[] {
  return withTrials(records, boxes.map((box) => {
    const standing = records.find((record) => record.box === box && record.owner === owner);
    return standing ? { ...standing, ownNvda: build } : { box, owner, release: NO_WORKER_TRIAL, code: NO_WORKER_TRIAL, core: NO_WORKER_TRIAL, startedAt, ownNvda: build };
  }));
}

/** The records after our NVDA is taken off `boxes`: a box with a worker trial keeps it, any other leaves the file. */
export function withoutOwnNvda(records: TrialRecord[], boxes: string[]): TrialRecord[] {
  return records.flatMap((record) => {
    if (!boxes.includes(record.box) || record.ownNvda === undefined) return [record];
    if (isOwnNvdaOnly(record)) return [];
    return [without(record, "ownNvda")];
  });
}

/** A new worker trial's records over the standing ones: the same owner's NVDA stays named on its box. */
export function withWorkerTrials(records: TrialRecord[], added: TrialRecord[]): TrialRecord[] {
  return withTrials(records, added.map((record) => {
    const own = records.find((standing) => standing.box === record.box && standing.owner === record.owner)?.ownNvda;
    return own === undefined ? record : { ...record, ownNvda: own };
  }));
}

function without(record: TrialRecord, field: "nvda" | "ownNvda"): TrialRecord {
  const copy = { ...record };
  delete copy[field];
  return copy;
}

/** The records once the worker trials on `boxes` have ended: a box that still carries our NVDA keeps a record of that alone. */
export function withoutWorkerTrials(records: TrialRecord[], boxes: string[]): TrialRecord[] {
  return records.flatMap((record) => {
    if (!boxes.includes(record.box)) return [record];
    if (record.ownNvda === undefined) return [];
    return [{ ...without(record, "nvda"), release: NO_WORKER_TRIAL, code: NO_WORKER_TRIAL, core: NO_WORKER_TRIAL }];
  });
}

const BOX = /^[A-Za-z0-9._-]+$/;

/** The shell command that prints the file, or nothing when there is none. A file that exists and cannot be read fails (non-zero), so it is never read as no trials. Run on the control plane. */
export const readTrialsCommand = (): string => `if [ -e ${TRIALS_PATH} ]; then cat ${TRIALS_PATH}; fi`;

/** The shell command that writes the records atomically (a temporary file in the same directory, then a rename). The content travels as base64, so it holds no shell syntax. */
export function writeTrialsCommand(records: TrialRecord[]): string {
  if (!records.every((record) => BOX.test(record.box))) throw new Error("a trial record names a box that is not a box name");
  const encoded = Buffer.from(`${JSON.stringify(records, null, 2)}\n`, "utf8").toString("base64");
  return `mkdir -p ${TRIALS_DIR} && echo ${encoded} | base64 -d > ${TRIALS_PATH}.tmp && mv ${TRIALS_PATH}.tmp ${TRIALS_PATH}`;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * Is this trial owned at `now`? `jobs` are the owner's fleet jobs (`fleet job list --label <owner>`), or null when that could not be read.
 * Not owned: the owner has none live, and the latest of (its start, the end of its latest job) is more than `OWNER_GRACE_MS` ago.
 */
export function ownershipOf({ record, jobs, now }: { record: TrialRecord; jobs: OwnerJob[] | null; now: number }): Ownership {
  if (jobs === null) return { owned: null, unownedSince: null, lastSeen: null };
  if (jobs.some((job) => job.state === "queued" || job.state === "running")) return { owned: true, unownedSince: null, lastSeen: iso(now) };
  const times = [Date.parse(record.startedAt), ...jobs.map((job) => Date.parse(job.finishedAt ?? "")).filter((ms) => !Number.isNaN(ms))];
  const lastSeen = Math.max(...times);
  const lapsed = lastSeen + OWNER_GRACE_MS;
  return lapsed > now ? { owned: true, unownedSince: null, lastSeen: iso(lastSeen) } : { owned: false, unownedSince: iso(lapsed), lastSeen: iso(lastSeen) };
}

/** How long a holder has to answer, from when it was told that another ticket waits for its idle trial box (A11-1092). */
export const ANSWER_MS = 10 * 60_000;

/**
 * THE COMMANDS THAT PUT THESE BOXES BACK ON PRODUCTION (A11-1159), in a checkout of control: one for those that carry only the worker's trial, one for those that
 * also carry our own NVDA.
 */
export function putBackCommands(holder: string, boxes: { box: string; ownNvda?: string }[]): string[] {
  const limit = (own: boolean): string => boxes.filter(({ ownNvda }) => (ownNvda !== undefined) === own).map(({ box }) => box).join(",");
  const [plain, own] = [limit(false), limit(true)];
  return [
    ...(plain ? [`pnpm run fleet:deploy -- --limit=${plain} --allow-protocol-change`] : []),
    ...(own ? [`pnpm run fleet:own-nvda -- --put-back --owner=${holder} --limit=${own} --allow-protocol-change`] : []),
  ];
}

/** What is known of a trial box nobody is using (A11-1092), as `fleet trial idle` answers it. `ask` is `none`, `not told yet`, `told <time>`, `ending` or `could not be ended`. */
export type TrialIdle = {
  idleSince: string | null; waiting: string[]; ask: string; askReason: string | null; keptUntil: string | null; keptReason: string | null;
  /** The queued jobs that have no box and could use this one, and how its holder's notice stands: `not told yet` or `told <time>` (A11-1159). */
  waitingJobs?: { id: string; label: string }[];
  notice?: string;
};

/** `fleet trial idle` as a status reads it: each trial box, or why they could not be told. */
export type TrialIdleRead = { boxes: (TrialIdle & { box: string; holder: string })[] } | { unread: string };

/** The idle fields are absent when the box is not in the answer, or nothing answered: a control plane one version behind sends none. */
export type TrialStatus = { box: string; owner: string; release: string; startedAt: string; ownNvda?: string } & Ownership & { orphaned: boolean } & Partial<TrialIdle>;

/** Every record with its ownership. `jobsOf` answers per owner, null when that owner's jobs could not be read. An unowned trial is ORPHANED: ownership already lapses `OWNER_GRACE_MS` after the owner's last sign, so unowned is "no fleet job for more than 2 h". */
export function trialStatuses({ records, jobsOf, now, idle = null }: { records: TrialRecord[]; jobsOf: (owner: string) => OwnerJob[] | null; now: number; idle?: TrialIdleRead | null }): TrialStatus[] {
  const cache = new Map<string, OwnerJob[] | null>();
  const jobs = (owner: string): OwnerJob[] | null => {
    if (!cache.has(owner)) cache.set(owner, jobsOf(owner));
    return cache.get(owner)!;
  };
  return records.map((record) => {
    const ownership = ownershipOf({ record, jobs: jobs(record.owner), now });
    const orphaned = ownership.owned === false; // owned lapses 2 h after the last sign of the owner, so unowned IS "no fleet job for more than 2 h"
    return { box: record.box, owner: record.owner, release: record.release, startedAt: record.startedAt, ...(record.ownNvda === undefined ? {} : { ownNvda: record.ownNvda }), ...ownership, orphaned, ...idleOf(record, idle) };
  });
}

/** The idle fields of this record's box, when the answer is about the same holder. */
function idleOf({ box, owner }: TrialRecord, idle: TrialIdleRead | null): Partial<TrialIdle> {
  const found = idle !== null && "boxes" in idle ? idle.boxes.find((entry) => entry.box === box && entry.holder === owner) : undefined;
  if (!found) return {};
  const { idleSince, waiting, ask, askReason, keptUntil, keptReason, waitingJobs, notice } = found;
  return { idleSince, waiting, ask, askReason, keptUntil, keptReason, ...(waitingJobs ? { waitingJobs } : {}), ...(notice ? { notice } : {}) };
}

/** What excusing needs: the trial file, and each owner's fleet jobs (null when they could not be read). */
export type TrialReading = { trials: TrialsRead; jobsOf: (owner: string) => OwnerJob[] | null };

/** A reader that was given no trial records: it excuses nothing. */
export const NO_TRIALS: TrialReading = { trials: { records: [] }, jobsOf: () => null };

/** A box's difference from the manifest, cut to what excusing reads. */
type TrialDifference = { box: string; field: string; has: string | null };

/** The two fields a trial may change on a box (`trialBoxRefusal` holds a trial's own jobs to the same two). */
export const TRIAL_FIELDS: readonly string[] = [WORKER_CODE_FIELD, NVDA_FIELD];

/** The worker code a box serves, told from its differences: a box that does not differ in it serves the manifest's. */
export function workerCodeOf(box: string, differences: TrialDifference[], manifestCode: string | null): string | null {
  const difference = differences.find((entry) => entry.box === box && entry.field === WORKER_CODE_FIELD);
  return difference ? difference.has : manifestCode;
}

/** Why this trial excuses nothing on its box, or null when it may: the box runs its release, it is young enough, and somebody owns it. */
function trialRefusal({ record, code, jobsOf, now }: { record: TrialRecord; code: string | null; jobsOf: TrialReading["jobsOf"]; now: number }): string | null {
  if (code !== record.code) return `the box serves worker code ${code ?? "unreported"}, not the trial's ${record.code}`;
  if (now - Date.parse(record.startedAt) >= TRIAL_MAX_MS) return `it started ${record.startedAt}, more than ${TRIAL_MAX_MS / 3_600_000} h ago`;
  const { owned, unownedSince } = ownershipOf({ record, jobs: jobsOf(record.owner), now });
  if (owned === null) return `the fleet jobs of ${record.owner} could not be read`;
  return owned ? null : `${record.owner} has had no fleet job for more than 2 h (unowned since ${unownedSince})`;
}

/** Whether a trial that may excuse its box made THIS difference. A record from before `nvda` was kept cannot name its NVDA, so any value passes; `TRIAL_MAX_MS` ends that. */
function madeByTrial(record: TrialRecord, { field, has }: TrialDifference): boolean {
  if (field === WORKER_CODE_FIELD) return true;
  return field === NVDA_FIELD && (record.nvda === undefined || (record.nvda !== null && has === record.nvda));
}

export type Excused<T> = {
  /** Every difference given, in order; one that a trial made carries the trial's owner in `trial`. */
  differences: (T & { trial?: string })[];
  /** One line per trial that did not excuse its differing box, or the one reason nothing could be excused. */
  refusals: string[];
};

/** Mark the differences that a trial made on purpose (A11-835). What cannot be read excuses nothing, and says so. PURE. */
export function excuseTrials<T extends TrialDifference>({ differences, manifestCode, reading, now }: {
  differences: T[]; manifestCode: string | null; reading: TrialReading; now: number;
}): Excused<T> {
  const { trials, jobsOf } = reading;
  if (differences.length === 0) return { differences, refusals: [] };
  if ("unreadable" in trials) return { differences, refusals: [`no trial is excused: ${trials.unreadable}`] };
  const refusals: string[] = [];
  const excusing = new Map<string, TrialRecord>();
  // Our own NVDA alone changes nothing a difference could be, so its record neither excuses nor is refused.
  for (const record of trials.records.filter((entry) => !isOwnNvdaOnly(entry) && differences.some((difference) => difference.box === entry.box))) {
    const refusal = trialRefusal({ record, code: workerCodeOf(record.box, differences, manifestCode), jobsOf, now });
    if (refusal === null) excusing.set(record.box, record);
    else refusals.push(`the trial of ${record.owner} on ${record.box} excuses nothing: ${refusal}`);
  }
  return { refusals, differences: differences.map((difference) => {
    const record = excusing.get(difference.box);
    return record && madeByTrial(record, difference) ? { ...difference, trial: record.owner } : difference;
  }) };
}

/** The differences no trial made: drift. */
export const notByTrial = <T extends { trial?: string }>(differences: T[]): T[] => differences.filter(({ trial }) => trial === undefined);

/**
 * A fleet reading with only its drift, for `overdueOf`: a box that differs only by its own trial is then not overdue, and one that differs in more is named for
 * that alone. The sweep's record keeps the box's time, so a box whose trial lapses is overdue at once.
 */
export function withoutTrialDifferences<R extends { drift: { differences: { trial?: string }[] } }>(reading: R): R {
  return { ...reading, drift: { ...reading.drift, differences: notByTrial(reading.drift.differences) } };
}

const hours = (ms: number): string => {
  const minutes = Math.round(ms / 60_000);
  return minutes >= 120 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
};

/** `15:12Z`: the time of day, which is enough for a question of ten minutes and a keep of hours. */
const clock = (ms: number): string => `${iso(ms).slice(11, 16)}Z`;

function askWords(holder: string, ask: string, reason: string | null | undefined): string | null {
  if (ask === "not told yet") return `${holder} not told yet`;
  if (ask === "ending") return "its trial here is being ended";
  if (ask === "could not be ended") return `its trial here could not be ended: ${reason}`;
  if (!ask.startsWith("told ")) return null;
  const told = Date.parse(ask.slice("told ".length));
  const refused = reason ? `; the put-back did not start: ${reason}` : "";
  return `${holder} told ${clock(told)}, its trial here may be ended from ${clock(told + ANSWER_MS)} unless it submits a job or keeps the box${refused}`;
}

function jobWords(jobs: { id: string; label: string }[]): string | null {
  if (!jobs.length) return null;
  const named = jobs.map(({ id, label }) => `${id} (${label})`).join(", ");
  return jobs.length === 1 ? `job ${named} waits and could use it` : `jobs ${named} wait and could use it`;
}

/** A notice ends nothing, so its words never say that the trial may be ended. */
function noticeWords(holder: string, notice: string | undefined): string | null {
  if (notice === undefined) return null;
  return notice.startsWith("told ") ? `${holder} told ${clock(Date.parse(notice.slice("told ".length)))}` : `${holder} ${notice}`;
}

/** How long a trial box has been idle, who waits for one and how the question to its holder stands; empty for a box in use or one nothing is known of. */
export function idleWords(holder: string, { idleSince, waiting = [], ask = "none", askReason, keptUntil, keptReason, waitingJobs = [], notice }: Partial<TrialIdle>, now: number): string {
  if (!idleSince) return "";
  const waits = waiting.length ? `${waiting.join(", ")} ${waiting.length === 1 ? "waits" : "wait"} for a box` : null;
  const kept = keptUntil ? `kept by ${holder} until ${clock(Date.parse(keptUntil))}: ${keptReason}` : null;
  const idle = `idle ${hours(now - Date.parse(idleSince))}`;
  return [idle, jobWords(waitingJobs), noticeWords(holder, notice), waits, kept, askWords(holder, ask, askReason)].filter(Boolean).join("; ");
}

/** The lines `fleet:status` prints: one `TRIAL` per box, and `TRIAL ORPHANED` instead for an orphaned one. */
/** The commands that undo what a box's record names: the worker's trial, our own NVDA, or both. */
function putBackAdvice({ release, ownNvda, owner, box }: TrialStatus): string {
  if (ownNvda === undefined) return "pnpm run fleet:deploy";
  const own = `--owner=${owner} --limit=${box}`;
  return release === NO_WORKER_TRIAL ? `pnpm run fleet:own-nvda -- --off ${own}` : `pnpm run fleet:own-nvda -- --put-back ${own} --allow-protocol-change`;
}

export function trialLines(statuses: TrialStatus[], now: number): string[] {
  return statuses.map((status) => {
    const words = idleWords(status.owner, status, now);
    const idle = words && `; ${words}`;
    const own = status.ownNvda === undefined ? "" : `our NVDA ${status.ownNvda}`;
    const what = [status.release === NO_WORKER_TRIAL ? "" : status.release, own].filter(Boolean).join(" and ");
    if (status.orphaned) {
      return `TRIAL ORPHANED ${status.box}: ${status.owner} has had no fleet job for ${hours(now - Date.parse(status.lastSeen!))}; put it back with ${putBackAdvice(status)}${idle}`;
    }
    const tooOld = now - Date.parse(status.startedAt) >= TRIAL_MAX_MS ? ` (older than ${TRIAL_MAX_MS / 3_600_000} h: its box counts as off the manifest)` : "";
    const note = `${status.owned === null ? " (owner unread: the fleet job service could not be asked)" : status.owned ? "" : " (unowned)"}${tooOld}`;
    return `TRIAL ${status.box}: ${what} for ${status.owner} since ${status.startedAt}${note}${idle}`;
  });
}

/** What follows the trial lines when which boxes are idle could not be told. */
export const trialIdleUnreadLine = (why: string): string => `TRIAL idle boxes and waits unread: ${why}`;

/** What stands in for the trial lines when the file could not be read. */
export const trialsUnreadLine = (why: string): string => `TRIAL records unread: ${why}`;

/** The records one trial deploy writes: one per box that took the release. */
export function recordsForDeploy({ boxes, ...trial }: { boxes: string[] } & Omit<TrialRecord, "box" | "nvda"> & { nvda: string | null }): TrialRecord[] {
  return boxes.map((box) => ({ box, ...trial }));
}

/** Those of `boxes` the last run deployed to AND read back (A11-846): a recap alone is not proof. */
export function deployedAndReadBack(boxes: string[], log: string): string[] {
  const served = new Set(readBackBoxes(log));
  return trialOutcome({ boxes, log: lastRunOf(log) }).deployed.filter((box) => served.has(box));
}

/**
 * THE PUT-BACK (A11-732): a deploy without `--trial` reads each box back on the manifest's core and worker code, so a box it read back has left the trial.
 * Read back means the recap shows it deployed AND the log holds what it served (A11-846): a box stopped by another box's failure has a clean recap.
 * Every other record stays, so a partial put-back names exactly what is still on trial.
 */
export function afterPutBack(records: TrialRecord[], log: string): { records: TrialRecord[]; cleared: string[] } {
  const cleared = deployedAndReadBack(records.filter((record) => !isOwnNvdaOnly(record)).map((record) => record.box), log);
  return { records: withoutWorkerTrials(records, cleared), cleared };
}

/** The put-back from the file's text: the records left and the boxes cleared, or why the file could not be read. A file that cannot be read is never "no records" (review of #183). */
export function putBackFromText(text: string, log: string): { records: TrialRecord[]; cleared: string[] } | { unreadable: string } {
  const read = parseTrials(text);
  return "unreadable" in read ? read : afterPutBack(read.records, log);
}
