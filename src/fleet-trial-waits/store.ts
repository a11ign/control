/**
 * WHO WAITS FOR A BOX, AND WHAT EACH TRIAL'S HOLDER WAS ASKED (A11-1092) AND TOLD (A11-1159). One versioned JSON file beside `trials.json`: the waits, the open
 * asks and notices, the keeps, when each trial box was last seen busy, and the asks and notices that have closed. Every change is one read-decide-write under `waits.lock` (`file-lock.ts`), and the
 * file is replaced by rename. Times are epoch milliseconds.
 *
 * A FILE NOBODY CAN READ IS NOT AN EMPTY ONE: nobody is asked, nothing is ended, nothing is written over it, and the reason is returned.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { withFileLock } from "../fleet-leases/file-lock.ts";
import { TRIALS_DIR } from "../fleet-trials.ts";

export const WAITS_VERSION = 1;
export const WAITS_PATH = `${TRIALS_DIR}/waits.json`;
export const WAITS_FILE_ENV = "A11Y_FLEET_WAITS_FILE";
/** How long a closed ask stays in the history. */
export const HISTORY_MS = 30 * 24 * 3_600_000;

export const waitsPathFromEnv = (env: NodeJS.ProcessEnv = process.env): string => env[WAITS_FILE_ENV] || WAITS_PATH;

export type Want = { count: number } | { boxes: string[] };

/** A ticket that waits for a box. `since` is when it began to wait, kept while it is refreshed; it lapses at `expiresAt`. */
export type Wait = { ticket: string; want: Want; since: number; expiresAt: number };

/** One question to one trial holder about one box. */
export type Ask = {
  id: string;
  holder: string;
  box: string;
  /** The trial it asks about: a new trial on the box is a new question. */
  trialStartedAt: string;
  idleSince: number;
  /** The tickets that wait for this box, and since when the first of them has. */
  waiting: string[];
  waitingSince: number;
  openedAt: number;
  /** When the holder was told, from which its time to answer runs; null until then. */
  toldAt: number | null;
  /** When the put-back of this box began, and why it failed; both null until one is made. */
  endingSince: number | null;
  failed: { at: number; reason: string } | null;
  /** The last put-back that was refused before its play started, so no box was changed and it is tried again. */
  notStarted?: { at: number; reason: string };
};

export type Keep = { box: string; holder: string; until: number; reason: string; at: number };

export type ClosedAsk = Omit<Ask, "trialStartedAt" | "failed" | "notStarted"> & { closedAt: number; outcome: string };

/** A box a notice names. `ended` marks one whose idle spell is over (A11-1159). */
export type NoticeBox = { box: string; trialStartedAt: string; idleSince: number; ended?: true };

/** What one trial holder is told of its idle boxes while jobs wait (A11-1159). It ends nothing, unlike an `Ask`. */
export type Notice = { id: string; holder: string; boxes: NoticeBox[]; jobs: { id: string; label: string }[]; openedAt: number; toldAt: number | null };

export type ClosedNotice = Notice & { closedAt: number; outcome: string };

export type WaitRecord = {
  version: typeof WAITS_VERSION;
  waits: Wait[];
  asks: Ask[];
  keeps: Keep[];
  lastBusy: Record<string, number>;
  history: ClosedAsk[];
  /** Optional, and the version stays 1: the control machine's checkouts can be one build apart, and an older build keeps keys it does not know. */
  notices?: Notice[];
  noticeHistory?: ClosedNotice[];
};

export const emptyRecord = (): WaitRecord => ({ version: WAITS_VERSION, waits: [], asks: [], keeps: [], lastBusy: {}, history: [] });

export type WaitRead = { ok: true; record: WaitRecord } | { ok: false; reason: string };

export class WaitsBusy extends Error {}

/** The asks with `gone` moved to the history, which drops what is older than `HISTORY_MS`. */
export function closeAsks(record: WaitRecord, gone: ReadonlyMap<string, string>, now: number): WaitRecord {
  const closed = record.asks.filter((ask) => gone.has(ask.id)).map((ask): ClosedAsk => {
    const { id, holder, box, idleSince, waiting, waitingSince, openedAt, toldAt, endingSince } = ask;
    return { id, holder, box, idleSince, waiting, waitingSince, openedAt, toldAt, endingSince, closedAt: now, outcome: gone.get(id)! };
  });
  return { ...record, asks: record.asks.filter((ask) => !gone.has(ask.id)), history: [...record.history, ...closed].filter((entry) => now - entry.closedAt < HISTORY_MS) };
}

const isWhole = (parsed: Partial<WaitRecord> | null): parsed is WaitRecord => parsed?.version === WAITS_VERSION
  && [parsed.waits, parsed.asks, parsed.keeps, parsed.history].every(Array.isArray) && typeof parsed.lastBusy === "object" && parsed.lastBusy !== null
  && [parsed.notices, parsed.noticeHistory].every((list) => list === undefined || Array.isArray(list));

export class WaitStore {
  readonly path: string;
  private readonly lockWaitMs: number;

  constructor(path: string, { lockWaitMs = 5_000 }: { lockWaitMs?: number } = {}) {
    this.path = path;
    this.lockWaitMs = lockWaitMs;
  }

  /** A missing file is a first run and reads as empty. */
  read(): WaitRead {
    if (!existsSync(this.path)) return { ok: true, record: emptyRecord() };
    let parsed: Partial<WaitRecord> | null;
    try { parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<WaitRecord> | null; } catch (cause) {
      return { ok: false, reason: `${this.path} is unreadable: ${(cause as Error).message}` };
    }
    return isWhole(parsed) ? { ok: true, record: parsed } : { ok: false, reason: `${this.path} is not a version ${WAITS_VERSION} record of trial waits` };
  }

  /** One change. `decide` returns the new record (or null to leave the file alone) and the answer. An unreadable file throws and is not written over. */
  change<T>(decide: (record: WaitRecord) => { record: WaitRecord | null; answer: T }): T {
    const lock = { lockWaitMs: this.lockWaitMs, pid: process.pid, what: "the trial waits", busy: (message: string) => new WaitsBusy(message) };
    return withFileLock(this.path, lock, () => {
      const read = this.read();
      if (!read.ok) throw new Error(read.reason);
      const { record, answer } = decide(read.record);
      if (record) {
        const temp = `${this.path}.${process.pid}.tmp`;
        writeFileSync(temp, `${JSON.stringify(record, null, 1)}\n`);
        renameSync(temp, this.path);
      }
      return answer;
    });
  }
}
