/**
 * THE THREE RECORDS `asleep.ts` reads, from this host's own disk (A11-1108), for a program already on the control plane. Never throws. A file that is not
 * there is an empty record; a read that fails, or text that is not the record, is `unreadable`.
 *
 * Imports `node:` built-ins and the pure modules of this folder only: `fleet-figures/read.ts` imports it, and that folder may reach no box client and no wake module.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTO_OFF_STATE_FILE, SINCE_RECORD, WAKE_PROOF_FILE, asleepReadOf } from "./records.ts";
import type { AsleepRead } from "./asleep.ts";

function fileText(path: string): string | null {
  try { return readFileSync(path, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function readAsleepHere(checkout = ".", sinceRecord = SINCE_RECORD): AsleepRead {
  try {
    return asleepReadOf(fileText(join(checkout, AUTO_OFF_STATE_FILE)), fileText(join(checkout, WAKE_PROOF_FILE)), fileText(sinceRecord));
  } catch (error) {
    return { unreadable: (error as Error).message };
  }
}
