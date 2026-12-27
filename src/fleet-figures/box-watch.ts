/**
 * THE BOX WATCH (A11-1061): what the idle power-off's own `/health` poll saw of each box, kept in `runs/fleet-box-watch.json`. It asks no box anything:
 * `fleet-auto-off.ts` hands it each answer it already has. A restarted capture server is its counts going down, a restarted reader is `recoveries` going
 * up, low memory is the check going from good to bad, and a box's own errors are its `recentErrors`.
 *
 * Imports `node:` built-ins and pure relatives only: it is part of the program that powers boxes off.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { writeJsonAtomic } from "../fleet-jobs/store.ts";
import { BOX_KINDS } from "./kinds.ts";
import type { LineReader } from "./kinds.ts";

/** Relative to control's checkout on the control plane, as auto-off's own state is. */
export const BOX_WATCH_PATH = "runs/fleet-box-watch.json";
/** A box that should be on and has not answered for this long is unreachable. */
export const SILENT_AFTER_MS = 10 * 60_000;
export const MAX_ERRORS_PER_BOX = 200;
/** Two readings of one boot's start time differ by no more than this: uptime is told in whole minutes. */
const SAME_BOOT_MS = 3 * 60_000;
const ERROR_ID = /^[A-Za-z0-9._:-]{1,80}$/;

export type Counts = { captures: number; failures: number; recoveries: number };
/** What one `/health` answer says that the watch keeps. Every part is absent when the answer does not say it. */
export type BoxHealth = { counts?: Counts; uptimeMinutes?: number; memoryOk?: boolean; recentErrors?: unknown[] };
export type BoxAnswer = { name: string; answered: boolean; expectedOn: boolean; health?: BoxHealth };
export type BoxError = { id: string; at: number; kind: string; reader: LineReader };
export type BoxRecord = {
  answeredAt: number | null;
  /** The last answer, or the last tick at which the box was not expected to be on: silence is counted from here. */
  quietSince: number;
  /** This silence has had its `box-unreachable` line. */
  silentSaid: boolean;
  counts: Counts | null;
  bootAt: number | null;
  memoryLow: boolean;
  errors: BoxError[];
};
/** `at` is the tick that wrote it: silence is told as of then, and never for time nobody was asking. */
export type BoxWatch = { version: 1; at: number; boxes: Record<string, BoxRecord> };
/** A pause between ticks longer than this says nothing about any box, so silence is counted again from the tick that ends it. */
export const TICK_GAP_MS = 5 * 60_000;

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {});
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function countsOf(vitals: Fields): Counts | undefined {
  const { captures, failures, recoveries } = vitals;
  return isNumber(captures) && isNumber(failures) && isNumber(recoveries) ? { captures, failures, recoveries } : undefined;
}

/** What the watch keeps of a `/health` body, or undefined when the body says none of it. */
export function healthOf(body: unknown): BoxHealth | undefined {
  const { vitals, readiness, recentErrors } = fieldsOf(body);
  const counts = countsOf(fieldsOf(vitals));
  const { uptimeMinutes } = fieldsOf(vitals);
  const memoryOk = fieldsOf(fieldsOf(fieldsOf(readiness).checks).freeMemory).ok;
  const health: BoxHealth = {
    ...(counts ? { counts } : {}),
    ...(counts && isNumber(uptimeMinutes) ? { uptimeMinutes } : {}),
    ...(typeof memoryOk === "boolean" ? { memoryOk } : {}),
    ...(Array.isArray(recentErrors) && recentErrors.length ? { recentErrors } : {}),
  };
  return Object.keys(health).length ? health : undefined;
}

/** One entry of a box's `recentErrors`, or null when it is not the shape asked for: a kind outside the closed list is dropped, never passed on. */
function ownError(box: string, value: unknown): BoxError | null {
  const { id, at, kind, reader } = fieldsOf(value);
  if (typeof id !== "string" || !ERROR_ID.test(id) || typeof at !== "string" || !Number.isFinite(Date.parse(at))) return null;
  if (!(BOX_KINDS as readonly unknown[]).includes(kind)) return null;
  return { id: `box:${box}:${id}`, at: Date.parse(at), kind: kind as string, reader: reader === "own" || reader === "guidepup" ? reader : "none" };
}

const wentDown = (before: Counts, now: Counts): boolean => now.captures < before.captures || now.failures < before.failures || now.recoveries < before.recoveries;

/**
 * What changed in the counts since the last answer. A box that was powered off and woken starts its counts again, and that is no error: a restarted
 * capture server is counts that went down while the box stayed up.
 */
function countErrors(before: BoxRecord, counts: Counts | undefined, bootAt: number | null): string[] {
  if (!before.counts || !counts) return [];
  if (wentDown(before.counts, counts)) {
    const rebooted = before.bootAt !== null && bootAt !== null && Math.abs(bootAt - before.bootAt) > SAME_BOOT_MS;
    return rebooted ? [] : ["capture-server-restarted"];
  }
  return counts.recoveries > before.counts.recoveries ? ["reader-restarted"] : [];
}

const found = (box: string, kind: string, at: number): BoxError => ({ id: `box:${box}:${kind}:${at}`, at, kind, reader: "none" });

function answeredRecord(before: BoxRecord, { name, health = {} }: BoxAnswer, now: number): BoxRecord {
  const bootAt = health.uptimeMinutes === undefined ? null : now - health.uptimeMinutes * 60_000;
  const memoryLow = health.memoryOk === undefined ? before.memoryLow : !health.memoryOk;
  const kinds = [...countErrors(before, health.counts, bootAt), ...(memoryLow && !before.memoryLow ? ["memory-low"] : [])];
  const seen = new Set(before.errors.map((error) => error.id));
  const own = (health.recentErrors ?? []).flatMap((value) => ownError(name, value) ?? []).filter((error) => !seen.has(error.id) && seen.add(error.id));
  return {
    answeredAt: now, quietSince: now, silentSaid: false, counts: health.counts ?? before.counts, bootAt: bootAt ?? before.bootAt, memoryLow,
    errors: [...before.errors, ...kinds.map((kind) => found(name, kind, now)), ...own],
  };
}

function silentRecord(before: BoxRecord, { name, expectedOn }: BoxAnswer, now: number): BoxRecord {
  if (!expectedOn) return { ...before, quietSince: now, silentSaid: false };
  if (before.silentSaid || now - before.quietSince < SILENT_AFTER_MS) return before;
  return { ...before, silentSaid: true, errors: [...before.errors, found(name, "box-unreachable", now)] };
}

const unseen = (now: number): BoxRecord => ({ answeredAt: null, quietSince: now, silentSaid: false, counts: null, bootAt: null, memoryLow: false, errors: [] });

/** The watch, one tick on. PURE. A box that is no longer asked drops out. */
export function advanceBoxWatch(previous: BoxWatch | null, answers: BoxAnswer[], now: number): BoxWatch {
  const resumed = previous !== null && now - previous.at > TICK_GAP_MS;
  const boxes = Object.fromEntries(answers.map((answer) => {
    const kept = previous?.boxes[answer.name] ?? unseen(now);
    const before = resumed ? { ...kept, quietSince: now } : kept;
    const next = answer.answered ? answeredRecord(before, answer, now) : silentRecord(before, answer, now);
    return [answer.name, { ...next, errors: next.errors.slice(-MAX_ERRORS_PER_BOX) }];
  }));
  return { version: 1, at: now, boxes };
}

/** The watch out of its file's text, or null when it is not one. */
export function parseBoxWatch(text: string): BoxWatch | null {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return null; }
  const { version, at, boxes } = fieldsOf(parsed);
  const whole = Object.values(fieldsOf(boxes)).every((record) => isNumber(fieldsOf(record).quietSince) && Array.isArray(fieldsOf(record).errors));
  return version === 1 && isNumber(at) && typeof boxes === "object" && boxes !== null && whole ? (parsed as BoxWatch) : null;
}

/** Read, advance and write. A file that is missing or unreadable starts the watch again. Throws when it cannot be written. */
export function recordBoxAnswers(answers: BoxAnswer[], { path, now, read = readFileSync, write }: { path: string; now: number; read?: typeof readFileSync; write?: typeof writeFileSync }): void {
  let previous: BoxWatch | null = null;
  try { previous = parseBoxWatch(read(path, "utf8") as string); } catch { /* the first tick, or a file that cannot be read */ }
  const next = advanceBoxWatch(previous, answers, now);
  if (write) write(path, JSON.stringify(next));
  else writeJsonAtomic(path, next);
}
