/**
 * IS A SILENT BOX ONLY ASLEEP (A11-1108)? The one rule every surface uses, over the two records the control plane already keeps. PURE.
 *
 * - `fleet-auto-off-state.json`: `shutdownRequestedAt[box]` is stamped after a successful `sleep.yml` and dropped at the first tick the box answers.
 * - `fleet-wake-proof.json`: `provenAt[box]` is set by a wake that worked and DELETED by one that failed (`wakeProofDelta`). The power-off only acts on a
 *   proven box, so a stamped box with no proof has failed a wake since. A proof newer than the stamp says it was woken after our power-off.
 *
 * The age of the proof does not matter: one that lapses while the box sleeps is not a failed wake.
 *
 * Imports nothing: `fleet-figures/read.ts` imports it, and that folder may reach no box client and no wake module.
 */

/** Epoch milliseconds by inventory name. */
export type Times = Record<string, number>;
export type AsleepRecords = { stamps: Times; proofs: Times };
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

/** Since when (ISO) the box has been asleep, or null when its silence is not our power-off's. */
export function asleepSince({ name, answered, parked }: { name: string; answered: boolean; parked: boolean }, { stamps, proofs }: AsleepRecords): string | null {
  if (answered || parked || !Object.hasOwn(stamps, name) || !Object.hasOwn(proofs, name)) return null;
  return proofs[name]! <= stamps[name]! ? new Date(stamps[name]!).toISOString() : null;
}

/** The time as every surface prints it: UTC, to the minute. */
export const minuteOf = (iso: string): string => `${iso.slice(0, 16)}Z`;

export const asleepLine = ({ box, since }: AsleepBox): string => `${box} asleep (switched off by us at ${minuteOf(since)}; a job that names it wakes it)`;

export const asleepUnreadLine = (why: string): string => `asleep boxes unread: ${why}`;
