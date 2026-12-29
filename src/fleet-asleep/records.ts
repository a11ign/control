/**
 * WHERE THE TWO RECORDS OF `asleep.ts` ARE, and what their texts say. PURE, shared by both readers (`read.ts`, `here.ts`).
 *
 * Kept out of `asleep.ts`, which the figures sender loads: a test keeps every name of the wake module's out of what that program can reach.
 */
import { parseProofs, parseStamps } from "./asleep.ts";
import type { AsleepRead } from "./asleep.ts";

/** Relative to the control plane's checkout; a test holds them equal to their writers' paths. */
export const AUTO_OFF_STATE_FILE = "runs/fleet-auto-off-state.json";
export const WAKE_PROOF_FILE = "runs/fleet-wake-proof.json";

/** The two files' texts as records. Null is a file that is not there: an empty record. */
export function asleepReadOf(state: string | null, proof: string | null): AsleepRead {
  const stamps = state === null ? {} : parseStamps(state);
  if (stamps === null) return { unreadable: `${AUTO_OFF_STATE_FILE} is not the power-off's state` };
  const proofs = proof === null ? {} : parseProofs(proof);
  if (proofs === null) return { unreadable: `${WAKE_PROOF_FILE} is not a wake-proof ledger` };
  return { stamps, proofs };
}
