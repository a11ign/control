/**
 * THE FREEZE'S DAY (A11-835): what `freeze-daily.ts` has frozen today, what it could not, and whether that is a failure yet.
 *
 * The timer fires every hour, and a firing works only on the boxes not yet frozen today. This is the state between firings, `runs/fleet-freeze-day.json`. Only the
 * wrapper writes it. The hourly drift check carries it into its own record, and the remote half of `fleet status` makes `boxAlerts` of `missed`.
 *
 * WHAT FAILS A FIRING. A lever that did not hold, at once and until the box is frozen. From `END_OF_DAY_HOUR_UTC`, also a working box that was not reached, never free
 * or given no verdict: before that hour a later firing may still get it, so it is only named. A lever that was put back and held is counted and never fails.
 *
 * A failure is a `missed` entry. It outlives midnight, and ends only when the box is frozen, is parked or leaves the inventory.
 *
 * Pure, and it starts no process: `fleet-drift.ts`, which may not, imports it.
 */

/** Relative to control's checkout on the control plane. */
export const FREEZE_DAY_PATH = "runs/fleet-freeze-day.json";
export const END_OF_DAY_HOUR_UTC = 20;
/** Longer than the night's gap between two firings (23:11 to 04:11) and a day of skipped ones: a record this old means the timer is not running. */
export const FREEZE_DAY_STALE_MS = 36 * 3_600_000;

export type MissWhy = "not-reached" | "not-held" | "never-free" | "no-verdict";
export type Unfrozen = { why: MissWhy; reason: string };
export type Missed = Unfrozen & { since: string };

/** What one firing did: every box it worked on is in `frozen` or in `unfrozen`. */
export type Firing = { frozen: string[]; putBack: Record<string, string[]>; unfrozen: Record<string, Unfrozen> };

type DayCount = { days: number; lastDay: string };
/** Per lever, on how many days it had to be put back, and on which boxes, since `since`. */
export type PutBackTally = { since: string; levers: Record<string, DayCount & { boxes: Record<string, DayCount> }> };

export type FreezeDay = {
  /** The UTC date of the firing that opened it. */
  day: string;
  /** The day's first firing: every later one queues for a box as of this time, so a box under long captures keeps its turn. */
  startedAt: string;
  checkedAt: string;
  frozen: string[];
  putBack: Record<string, string[]>;
  putBackTally: PutBackTally;
  /** The boxes not frozen yet today, by what the last firing met. */
  unreachable: string[];
  failed: string[];
  /** Box -> who held it. */
  leased: Record<string, string>;
  /** Box -> how a play ended that gave no verdict on it. */
  unfinished: Record<string, string>;
  parked: string[];
  missed: Record<string, Missed>;
};

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
export const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
/** An object's string values, or its string-list values: what a record holds per box. */
const mapOf = <T>(value: unknown, keep: (item: unknown) => T | null): Record<string, T> =>
  (isObject(value) ? Object.fromEntries(Object.entries(value).flatMap(([key, item]) => { const kept = keep(item); return kept === null ? [] : [[key, kept]]; })) : {});
export const stringLists = (value: unknown): Record<string, string[]> => mapOf(value, strings);
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

const byName = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });
export const sorted = (boxes: Iterable<string>): string[] => [...new Set(boxes)].sort(byName);
const sortedKeys = <T>(byBox: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(byBox).sort(([a], [b]) => byName(a, b)));
const only = <T>(byBox: Record<string, T>, boxes: string[]): Record<string, T> => Object.fromEntries(Object.entries(byBox).filter(([box]) => boxes.includes(box)));

const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

// ---- the levers that come back by themselves -------------------------------------------------------------------------------------------------------

/**
 * The put-backs whose cause is known not to be a fault of the freeze. Windows sets `wuauserv` back to manual about 13 minutes after some restarts, and enables
 * `PcaPatchDbTask` again within minutes of one, with the `DisablePCA` policy set too (both read on a box, 2026-12-22, in A11-835's pull request).
 */
const EXPECTED_PUT_BACKS = [/\bwuauserv\b/, /\bPcaPatchDbTask\b/];
export const isExpectedPutBack = (lever: string): boolean => EXPECTED_PUT_BACKS.some((expected) => expected.test(lever));

const countedOn = (day: string, before: DayCount | undefined): DayCount =>
  (before?.lastDay === day ? before : { days: (before?.days ?? 0) + 1, lastDay: day });

function tallied(tally: PutBackTally, putBack: Record<string, string[]>, day: string): PutBackTally {
  const levers = { ...tally.levers };
  for (const [box, names] of Object.entries(putBack)) {
    for (const lever of new Set(names)) {
      const before = levers[lever];
      levers[lever] = { ...countedOn(day, before), boxes: { ...before?.boxes, [box]: countedOn(day, before?.boxes[box]) } };
    }
  }
  return { since: tally.since, levers };
}

// ---- the day ---------------------------------------------------------------------------------------------------------------------------------------

/** The boxes a day has not frozen, with why, out of its own lists. */
function unfrozenOf(day: FreezeDay): Record<string, Unfrozen> {
  const listed = (boxes: string[], why: MissWhy, reason: string) => boxes.map((box) => [box, { why, reason }] as const);
  const mapped = (boxes: Record<string, string>, why: MissWhy) => Object.entries(boxes).map(([box, reason]) => [box, { why, reason }] as const);
  return Object.fromEntries([
    ...listed(day.unreachable, "not-reached", `not reached on ${day.day}`), ...listed(day.failed, "not-held", `the freeze did not hold on ${day.day}`),
    ...mapped(day.leased, "never-free"), ...mapped(day.unfinished, "no-verdict"),
  ]);
}

/** `missed` with these boxes in it. An entry keeps its first time, and a lever that did not hold is not forgotten because the box was off when it was tried again. */
function withMissed(missed: Record<string, Missed>, unfrozen: Record<string, Unfrozen>, at: string): Record<string, Missed> {
  const next = { ...missed };
  for (const [box, { why, reason }] of Object.entries(unfrozen)) {
    const before = next[box];
    if (before?.why === "not-held" && why !== "not-held") continue;
    next[box] = { why, reason, since: before?.since ?? at };
  }
  return next;
}

/**
 * The day a firing works on: today's, or a new one. A working box the last day named and never froze was missed that day, even when no firing ran late enough to say so.
 * A box that is parked now, or gone from the inventory, is dropped from what is owed.
 */
export function openDay(previous: FreezeDay | null, { working, parked, at }: { working: string[]; parked: string[]; at: Date }): FreezeDay {
  const day = dayOf(at);
  if (previous?.day === day) {
    return { ...previous, parked, missed: only(previous.missed, working), unreachable: previous.unreachable.filter((box) => working.includes(box)),
      failed: previous.failed.filter((box) => working.includes(box)), leased: only(previous.leased, working), unfinished: only(previous.unfinished, working) };
  }
  const missed = previous === null ? {} : { ...withMissed({}, unfrozenOf(previous), previous.checkedAt), ...previous.missed };
  return { day, startedAt: at.toISOString(), checkedAt: at.toISOString(), frozen: [], putBack: {}, putBackTally: previous?.putBackTally ?? { since: day, levers: {} },
    unreachable: [], failed: [], leased: {}, unfinished: {}, parked, missed: only(missed, working) };
}

export const leftToFreeze = (day: FreezeDay, working: string[]): string[] => working.filter((box) => !day.frozen.includes(box));

/** Past the hour from which a box that is not frozen is a miss. It is the firing's start that counts, so one that began at 19:11 and ran late is not the verdict. */
const isEndOfDay = (startedAt: Date): boolean => startedAt.getUTCHours() >= END_OF_DAY_HOUR_UTC;

/** The day after one firing. `unfrozen` replaces what earlier firings said of the same boxes. */
export function afterFiring(day: FreezeDay, firing: Firing, { startedAt, endedAt }: { startedAt: Date; endedAt: Date }): FreezeDay {
  const boxesWith = (why: MissWhy): string[] => sorted(Object.keys(firing.unfrozen).filter((box) => firing.unfrozen[box]?.why === why));
  const reasonsWith = (why: MissWhy): Record<string, string> => Object.fromEntries(boxesWith(why).map((box) => [box, firing.unfrozen[box]!.reason]));
  const misses = Object.fromEntries(Object.entries(firing.unfrozen).filter(([, { why }]) => why === "not-held" || isEndOfDay(startedAt)));
  const owed = Object.fromEntries(Object.entries(day.missed).filter(([box]) => !firing.frozen.includes(box)));
  const putBack = { ...day.putBack };
  for (const [box, levers] of Object.entries(firing.putBack)) putBack[box] = [...new Set([...(putBack[box] ?? []), ...levers])];
  return {
    ...day, checkedAt: endedAt.toISOString(), frozen: sorted([...day.frozen, ...firing.frozen]), putBack: sortedKeys(putBack),
    putBackTally: tallied(day.putBackTally, firing.putBack, day.day),
    unreachable: boxesWith("not-reached"), failed: boxesWith("not-held"), leased: reasonsWith("never-free"), unfinished: reasonsWith("no-verdict"),
    missed: sortedKeys(withMissed(owed, misses, endedAt.toISOString())),
  };
}

export function dayExitCode(day: FreezeDay, working: string[], startedAt: Date): 0 | 1 {
  const leverNotHeld = Object.values(day.missed).some(({ why }) => why === "not-held");
  return leverNotHeld || (isEndOfDay(startedAt) && leftToFreeze(day, working).length > 0) ? 1 : 0;
}

/** The day as the journal says it, one fact per line. */
export function dayLines(day: FreezeDay, working: string[]): string[] {
  const left = Object.entries(unfrozenOf(day)).map(([box, { why, reason }]) => `not frozen yet: ${box} (${why}: ${reason})`);
  const missed = Object.entries(day.missed).map(([box, { why, reason, since }]) => `MISSED: ${box} since ${since} (${why}: ${reason})`);
  const putBack = Object.entries(day.putBackTally.levers).filter(([, { lastDay }]) => lastDay === day.day).map(([lever, { days, boxes }]) =>
    `put back today, ${isExpectedPutBack(lever) ? "expected" : "not on the expected list"}: ${lever} (${days} day(s) since ${day.putBackTally.since}: ${
      sorted(Object.keys(boxes)).map((box) => `${box} ${boxes[box]!.days}`).join(", ")})`);
  return [`${day.day}: ${working.length - leftToFreeze(day, working).length} of ${working.length} working box(es) frozen today`,
    ...(day.parked.length > 0 ? [`parked, so left alone: ${day.parked.join(", ")}`] : []), ...left, ...missed, ...putBack];
}

// ---- the file --------------------------------------------------------------------------------------------------------------------------------------

const MISS_WHYS: readonly string[] = ["not-reached", "not-held", "never-free", "no-verdict"] satisfies MissWhy[];
const missedFrom = (value: unknown): Missed | null =>
  (isObject(value) && typeof value.why === "string" && MISS_WHYS.includes(value.why) && typeof value.reason === "string" && typeof value.since === "string"
    ? { why: value.why as MissWhy, reason: value.reason, since: value.since } : null);
const countFrom = (value: unknown): DayCount | null =>
  (isObject(value) && typeof value.days === "number" && typeof value.lastDay === "string" ? { days: value.days, lastDay: value.lastDay } : null);

function tallyFrom(value: unknown, day: string): PutBackTally {
  if (!isObject(value) || typeof value.since !== "string") return { since: day, levers: {} };
  const levers = mapOf(value.levers, (lever) => { const count = countFrom(lever); return count === null || !isObject(lever) ? null : { ...count, boxes: mapOf(lever.boxes, countFrom) }; });
  return { since: value.since, levers };
}

/** The day out of its file's text, or `null` when it is not one. */
export function parseFreezeDay(source: string): FreezeDay | null {
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { return null; }
  if (!isObject(parsed)) return null;
  const { day, startedAt, checkedAt } = parsed;
  if (typeof day !== "string" || typeof startedAt !== "string" || typeof checkedAt !== "string" || !Number.isFinite(Date.parse(startedAt)) || !Number.isFinite(Date.parse(checkedAt))) return null;
  // A `missed` that lost an entry would read as a box that is frozen.
  const missed = mapOf(parsed.missed, missedFrom);
  if (!isObject(parsed.missed) || Object.keys(missed).length !== Object.keys(parsed.missed).length) return null;
  return { day, startedAt, checkedAt, frozen: strings(parsed.frozen), putBack: stringLists(parsed.putBack), putBackTally: tallyFrom(parsed.putBackTally, day),
    unreachable: strings(parsed.unreachable), failed: strings(parsed.failed), leased: mapOf(parsed.leased, text), unfinished: mapOf(parsed.unfinished, text),
    parked: strings(parsed.parked), missed };
}
