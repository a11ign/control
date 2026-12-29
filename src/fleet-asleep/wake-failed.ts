/**
 * A HAND-RUN `ansible/wake.yml` THAT DID NOT WAKE A BOX drops that box's wake proof, as `fleet:wake` does (A11-1108): without it the box would go on reading
 * `asleep`. Run by the play, on the control plane, under the ledger's own lock (`proofWriteCommand`):
 *
 *     flock <ledger>.lock node src/fleet-asleep/wake-failed.ts <ledger> <box>
 *
 * Imports `node:` built-ins and `asleep.ts` only, and not `fleet-wake.ts`: a module a play runs, with all it imports, is on the list of what a play reads
 * (A11-1094), and the wake module reaches most of control. A test holds the result equal to `advanceWakeProof`'s. Exit 1 when the ledger is not one.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { parseProofs } from "./asleep.ts";

const [path, box] = process.argv.slice(2);
if (!path || !box) {
  process.stderr.write("usage: wake-failed.ts <ledger> <box>\n");
  process.exit(2);
}
if (existsSync(path)) {
  const provenAt = parseProofs(readFileSync(path, "utf8"));
  if (provenAt === null) {
    process.stderr.write(`${path} is not a wake-proof ledger\n`);
    process.exit(1);
  }
  delete provenAt[box];
  writeFileSync(`${path}.tmp`, `${JSON.stringify({ provenAt }, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}
