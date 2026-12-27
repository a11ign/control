/**
 * ERROR LINES WAIT HERE until the door has accepted them (A11-1061). The file also remembers which errors were already taken in, so one read twice is one
 * line, and counts the lines a full box dropped. Nothing is lost without being counted.
 */
import { mkdirSync, readFileSync, renameSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { writeJsonAtomic } from "../fleet-jobs/store.ts";
import { LOOKBACK_MS } from "./errors.ts";
import type { ErrorLine } from "./errors.ts";

export const MAX_LINES = 5_000;
export const MAX_BYTES = 1024 * 1024;
const MAX_SEEN = 20_000;
/** Longer than the lookback, so an error that is asked for again is still known. */
const SEEN_FOR_MS = LOOKBACK_MS + 24 * 3_600_000;

/** Since when boxes have stood idle while jobs wait, and when that was last read. */
export type IdleWaiting = { since: number; seenAt: number };
export type Outbox = { version: 1; lines: ErrorLine[]; lost: number; seen: Record<string, number>; readTo: number | null; idleWaiting?: IdleWaiting | null };

export const emptyOutbox = (): Outbox => ({ version: 1, lines: [], lost: 0, seen: {}, readTo: null });

/** The file, or an empty outbox when there is none. A file that cannot be read is moved aside and said, never written over. */
export function loadOutbox(path: string, log: (line: string) => void): Outbox {
  if (!existsSync(path)) return emptyOutbox();
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Outbox;
    if (parsed.version === 1 && Array.isArray(parsed.lines) && typeof parsed.lost === "number" && typeof parsed.seen === "object") return parsed;
  } catch { /* said below */ }
  renameSync(path, `${path}.unreadable`);
  log(`the outbox could not be read, so it was moved to ${path}.unreadable and a new one started`);
  return emptyOutbox();
}

export function saveOutbox(path: string, outbox: Outbox): void {
  mkdirSync(dirname(path), { recursive: true });
  writeJsonAtomic(path, outbox);
}

/** A gap in the readings longer than this starts the time again: nothing says the boxes stood idle through it. */
const IDLE_GAP_MS = 5 * 60_000;

/** The outbox after one reading of how many boxes stand idle while jobs wait. */
export function timeIdle(outbox: Outbox, boxes: number, now: number): Outbox {
  if (boxes === 0) return { ...outbox, idleWaiting: null };
  const before = outbox.idleWaiting;
  return { ...outbox, idleWaiting: { since: before && now - before.seenAt <= IDLE_GAP_MS ? before.since : now, seenAt: now } };
}

/** How many of the oldest lines must go for the rest to fit. */
function excess(lines: ErrorLine[]): number {
  let bytes = 0;
  let kept = 0;
  while (kept < Math.min(lines.length, MAX_LINES)) {
    bytes += Buffer.byteLength(JSON.stringify(lines[lines.length - 1 - kept]));
    if (bytes > MAX_BYTES) break;
    kept += 1;
  }
  return lines.length - kept;
}

/** The outbox with the errors not seen before in it. When it is full the oldest go, and are added to the lost count. */
export function takeIn(outbox: Outbox, errors: ErrorLine[], now: number): Outbox {
  const seen = Object.fromEntries(Object.entries(outbox.seen).filter(([, at]) => now - at < SEEN_FOR_MS));
  const fresh = errors.filter((error) => {
    if (seen[error.id] !== undefined) return false;
    seen[error.id] = now;
    return true;
  });
  const lines = [...outbox.lines, ...fresh];
  const gone = excess(lines);
  return { ...outbox, lines: lines.slice(gone), lost: outbox.lost + gone, seen: Object.fromEntries(Object.entries(seen).slice(-MAX_SEEN)) };
}
