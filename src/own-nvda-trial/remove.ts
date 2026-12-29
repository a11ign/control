/**
 * THE TICKET'S OWN FOLDER, REMOVED ONCE NOTHING NEEDS IT (A11-1134): after a put-back or an `--off`, and only `own-nvda-trials/<ticket>`. It stays while a
 * trial record of the ticket still names an add-on, or while another lease of the ticket is live, because a second put-on may just have copied its build.
 */
import { parseTrials, readTrialsCommand } from "../fleet-trials.ts";
import { removeMade, ticketFolder, type BuildDeps } from "./build.ts";

export type Lease = { id: string; kind: string; label: string };

export type RemoveDeps = { remote: BuildDeps["remote"]; leases: () => Lease[] };

const otherLease = (leases: Lease[], owner: string, ownLease: string | undefined): Lease | undefined =>
  leases.find((lease) => lease.label === owner && lease.id !== ownLease && lease.kind !== "read");

/**
 * The folder THIS run fetched, after a refusal. Another run of the ticket may have found the build in it meanwhile, so it stays while that run holds a lease,
 * and when the leases cannot be read.
 */
export function discardFetched(folder: string, { owner, ownLease }: { owner: string; ownLease: string }, { remote, leases }: RemoveDeps, say: (line: string) => void): void {
  try {
    const other = otherLease(leases(), owner, ownLease);
    if (other) say(`  ${folder} is kept: ${owner} has another live lease, ${other.id}.\n`);
    else removeMade(folder, remote);
  } catch (cause) {
    say(`  ${folder} was NOT removed: ${(cause as Error).message}\n`);
  }
}

function stillNeeded(owner: string, ownLease: string | undefined, { remote, leases }: RemoveDeps): string | null {
  const read = parseTrials(remote(readTrialsCommand()));
  if ("unreadable" in read) throw new Error(read.unreadable);
  const boxes = read.records.filter((record) => record.owner === owner && record.ownNvda !== undefined).map((record) => record.box);
  if (boxes.length) return `${boxes.join(", ")} still carries our NVDA for ${owner}`;
  const other = otherLease(leases(), owner, ownLease);
  return other ? `${owner} has another live lease, ${other.id}` : null;
}

/** 1 when the folder could not be dealt with: the boxes are back, and the command says what is left. */
export function removeTicketFolder({ owner, ownLease }: { owner: string; ownLease: string | undefined }, deps: RemoveDeps, say: (line: string) => void): number {
  const folder = ticketFolder(owner);
  try {
    if (deps.remote(`if [ -e '${folder}' ]; then echo there; fi`).trim() === "") return 0;
    const why = stillNeeded(owner, ownLease, deps);
    if (why) {
      say(`  ${folder} is kept: ${why}.\n`);
      return 0;
    }
    deps.remote(`rm -rf '${folder}'`);
    say(`  removed ${folder} on the control machine.\n`);
    return 0;
  } catch (cause) {
    say(`  the boxes are back, but ${folder} was NOT removed: ${(cause as Error).message}\n`);
    return 1;
  }
}
