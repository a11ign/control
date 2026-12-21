/**
 * WHEN A BOX WAS KNOWN TO BE SILENT BEFORE THE SWEEP RECORD EXISTED (A11-784).
 *
 * The sweep (`fleet-since.ts`) starts each box's clock at its first sweep. `a11y-fleet-sweep.timer` was installed on 2026-12-21 at 01:10Z, so a box that had
 * been off the network for days read as silent for minutes, and the board's 24 h list stayed empty for a day. A box listed here is silent in the live reading
 * AND in the record; its clock then starts at the earlier of the two times. A box that answers is never listed (the live reading wins), so an entry
 * cannot outlive the outage it names. Add an entry only for a dated, committed source; remove it once the record is older than it.
 */
export type KnownSilent = Record<string, { since: string; source: string }>;

const SOURCE = "control #167 (A11-604, merged 2026-12-15T01:49:44Z): a11y-worker-2, 3, 4, 5 and 11 are off the network";

export const KNOWN_SILENT: KnownSilent = {
  "a11y-worker-2": { since: "2026-12-15T01:49:44Z", source: SOURCE },
  "a11y-worker-3": { since: "2026-12-15T01:49:44Z", source: SOURCE },
  "a11y-worker-4": { since: "2026-12-15T01:49:44Z", source: SOURCE },
  "a11y-worker-5": { since: "2026-12-15T01:49:44Z", source: SOURCE },
};
