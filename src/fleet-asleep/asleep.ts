/**
 * IS A SILENT BOX ONLY ASLEEP (A11-1108)? The one rule every surface uses, over three records the control plane already keeps. PURE.
 *
 * - `fleet-auto-off-state.json`: `shutdownRequestedAt[box]` is stamped after a successful `sleep.yml` and dropped at the first tick the box answers.
 * - `fleet-wake-proof.json`: `provenAt[box]` is set by a wake that worked and DELETED by one that failed (`wakeProofDelta`). The power-off only acts on a
 *   proven box, so a stamped box with no proof has failed a wake since. A proof newer than the stamp says it was woken after our power-off.
 * - the sweep's record (`since.json`): `boxes[box].wakeFailedAt` is when the sweep's own wake of a box still silent failed (A11-1218). It stands when the
 *   ledger could not be written and the old proof survived. A failure older than the stamp is over: the box has answered and been switched off anew since.
 *
 * The age of the proof does not matter: one that lapses while the box sleeps is not a failed wake.
 *
 * Imports nothing: `fleet-figures/read.ts` imports it, and that folder may reach no box client and no wake module.
 */

/** Epoch milliseconds by inventory name. */
export type Times = Record<string, number>;
export type AsleepRecords = { stamps: Times; proofs: Times; failedWakes: Times };
/** The records, or why they could not be read: then no box is called asleep. */
export type AsleepRead = AsleepRecords | { unreadable: string };
export type AsleepBox = { box: string; since: string };

function timesOf(text: string, key: string): Times | null {
  let held: unknown;
  try { held = (JSON.parse(text) as Record<string, unknown> | null)?.[key]; } catch { return null; }
  if (typeof held !== "object" || held === null || Array.isArray(held)) return null;
  return Object.fromEntries(Object.entries(held).filter((entry): entry is [string, number] => Number.isFinite(entry[1])));
}

/** The power-off's stamps out of its state file's text, or null when the text is not one. */
export const parseStamps = (text: string): Times | null => timesOf(text, "shutdownRequestedAt");
/** The wake proofs out of the ledger's text, or null when the text is not one. */
export const parseProofs = (text: string): Times | null => timesOf(text, "provenAt");

/** The sweep's failed wakes out of its record's text, or null when the text is not that record. Its other fields are `fleet-since.ts`'s to judge. */
export function parseFailedWakes(text: string): Times | null {
  let held: unknown;
  try { held = JSON.parse(text); } catch { return null; }
  const { version, boxes } = (held ?? {}) as { version?: unknown; boxes?: unknown };
  if (version !== 1 || typeof boxes !== "object" || boxes === null || Array.isArray(boxes)) return null;
  const times = Object.entries(boxes).map(([box, entry]) => [box, timeOf((entry as { wakeFailedAt?: unknown } | null)?.wakeFailedAt)] as const);
  return Object.fromEntries(times.filter(([, at]) => Number.isFinite(at)));
}

/** NaN for anything but a string of a time: `Date.parse` alone reads the number 7 as a year. */
const timeOf = (value: unknown): number => (typeof value === "string" ? Date.parse(value) : Number.NaN);

/** Since when (ISO) the box has been asleep, or null when its silence is not our power-off's. */
export function asleepSince({ name, answered, parked }: { name: string; answered: boolean; parked: boolean }, { stamps, proofs, failedWakes }: AsleepRecords): string | null {
  if (answered || parked || !Object.hasOwn(stamps, name) || !Object.hasOwn(proofs, name)) return null;
  if (Object.hasOwn(failedWakes, name) && failedWakes[name]! >= stamps[name]!) return null;
  return proofs[name]! <= stamps[name]! ? new Date(stamps[name]!).toISOString() : null;
}

/** Whether our own power-off explains a box's silence. False when the records could not be read (null). The caller has ruled out a parked box. */
export const explainedByPowerOff = (name: string, records: AsleepRecords | null): boolean =>
  records !== null && asleepSince({ name, answered: false, parked: false }, records) !== null;

/**
 * Whether a sweep's finding that the box is unreachable still stands (A11-1118). The sweep reads the fleet twice, so a box switched off between the two is
 * recorded unreachable although nobody tried to wake it. The finding does not stand for a box that is asleep, nor for one that has answered since the
 * sweep: a wake that worked left a newer proof, or the caller knows of a later answer (`answeredAt`). With no records, nothing says it is asleep.
 */
export function sweptSilenceStands(name: string, { sweptAt, records, answeredAt = 0 }: { sweptAt: string; records: AsleepRecords | null; answeredAt?: number }): boolean {
  if (explainedByPowerOff(name, records)) return false;
  return !(Math.max(answeredAt, records?.proofs[name] ?? 0) > Date.parse(sweptAt));
}

/** The time as every surface prints it: UTC, to the minute. */
export const minuteOf = (iso: string): string => `${iso.slice(0, 16)}Z`;

export const asleepLine = ({ box, since }: AsleepBox): string => `${box} asleep (switched off by us at ${minuteOf(since)}; a job that names it wakes it)`;

export const asleepUnreadLine = (why: string): string => `asleep boxes unread: ${why}`;
