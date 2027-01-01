/**
 * WHERE THE THREE RECORDS OF `asleep.ts` ARE, and what their texts say. PURE, shared by both readers (`read.ts`, `here.ts`).
 *
 * Kept out of `asleep.ts`, which the figures sender loads: a test keeps every name of the wake module's out of what that program can reach.
 */
import { parseFailedWakes, parseProofs, parseStamps } from "./asleep.ts";
import type { AsleepRead } from "./asleep.ts";

/** Relative to the control plane's checkout; a test holds them equal to their writers' paths. */
export const AUTO_OFF_STATE_FILE = "runs/fleet-auto-off-state.json";
export const WAKE_PROOF_FILE = "runs/fleet-wake-proof.json";
/** The sweep's record, outside every checkout; a literal a test holds equal to `SINCE_RECORD_PATH`, whose module brings an ssh route with it. */
export const SINCE_RECORD = "/var/lib/a11y-fleet-sweep/since.json";

/** The three files' texts as records. Null is a file that is not there: an empty record. */
export function asleepReadOf(state: string | null, proof: string | null, since: string | null): AsleepRead {
  const stamps = state === null ? {} : parseStamps(state);
  if (stamps === null) return { unreadable: `${AUTO_OFF_STATE_FILE} is not the power-off's state` };
  const proofs = proof === null ? {} : parseProofs(proof);
  if (proofs === null) return { unreadable: `${WAKE_PROOF_FILE} is not a wake-proof ledger` };
  const failedWakes = since === null ? {} : parseFailedWakes(since);
  if (failedWakes === null) return { unreadable: `${SINCE_RECORD} is not the sweep's record` };
  return { stamps, proofs, failedWakes };
}
