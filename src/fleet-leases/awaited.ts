/**
 * DOES A QUEUED JOB WANT THIS BOX (A11-834). `sleep.yml` runs this directly before `shutdown.exe` when auto-off dispatched it:
 *
 *     node --import <tsx> src/fleet-leases/awaited.ts <box>
 *
 * Exit 0 only when nobody waits. Anything else leaves the box up: `AWAITED_EXIT` says it is wanted, or that the ledger cannot say, and any other code is a
 * check that did not run, which the play reports as a failure. It reads the QUEUE and never the leases: auto-off's own `maintain` lease on the box is live at this moment.
 */
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ledgerOnThisHost } from "./booking.ts";
import { queuedFor } from "./grant.ts";
import type { LeaseLedger } from "./ledger.ts";

/** Not 1, which node ends with when it cannot load or run the file. `sleep.yml` reads this number. */
export const AWAITED_EXIT = 3;

export function awaitedRefusal(ledger: LeaseLedger, box: string | undefined): string | null {
  if (!box) return "usage: awaited.ts <box>";
  const read = ledger.live();
  if (!read.ok) return read.reason;
  const waiting = queuedFor(read.ledger, box);
  return waiting.length ? `${box} is wanted by ${waiting.join(", ")}` : null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  const refusal = awaitedRefusal(ledgerOnThisHost(), process.argv[2]);
  if (refusal !== null) {
    process.stdout.write(`${refusal}\n`);
    process.exitCode = AWAITED_EXIT;
  }
}
