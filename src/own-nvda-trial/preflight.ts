/**
 * WHAT `--preflight` ASKS THAT THE REAL RUN WOULD ASK LATER (A11-1134), writing nothing: another ticket's trial record on a box, a play that runs on one,
 * and for own-nvda.yml each box's `/health`. `deploy.yml` changes a box before `own-nvda.yml` would have been asked any of it.
 */
import { changeTrials } from "../fleet-deploy-runs/trial-records.ts";
import { startCheckCommand } from "../fleet-deploy-runs/start-check.ts";
import { playUnitName } from "../fleet-play-unit.ts";
import { inventoryName, type WorkerHealth } from "../fleet-status.ts";
import type { TrialRecord } from "../fleet-trials.ts";

type Worker = { name: string; url: string };

export type GateDeps = {
  ssh: (command: string, options?: { capture?: boolean; timeoutMs?: number }) => unknown;
  readFleet: () => { workers: Worker[]; refusal: string | null };
  probe: (worker: Worker) => Promise<{ reachable: boolean; health?: WorkerHealth }>;
};

export type Gates = {
  chosen: string; boxes: string[];
  /** own-nvda.yml putting on, which needs every box to answer; taking off lets a silent one through to the deploy. */
  putOn: boolean;
  /** A11-1163: the boxes the real run wakes first, so their silence now refuses nothing. */
  waking: string[];
  /** How the real run would change the trial records. It throws what refuses. */
  change: ((standing: TrialRecord[]) => TrialRecord[]) | null;
};

function recordRefusal(change: Gates["change"], ssh: GateDeps["ssh"]): string | null {
  if (!change) return null;
  try {
    // Null after the check: the records are read and never written.
    const read = changeTrials(ssh, (standing) => {
      change(standing);
      return null;
    });
    return "unreadable" in read ? read.unreadable : null;
  } catch (cause) {
    return (cause as Error).message;
  }
}

function runningRefusal(chosen: string, boxes: string[], ssh: GateDeps["ssh"]): string | null {
  try {
    ssh(startCheckCommand({ unit: playUnitName(chosen), boxes, readOnly: true }), { capture: true });
    return null;
  } catch {
    return `a play is running on ${boxes.join(", ")} or over the whole fleet, or what runs could not be read`;
  }
}

async function boxRefusal(box: string, worker: Worker | undefined, putOn: boolean, probe: GateDeps["probe"]): Promise<string | null> {
  if (!worker) return `${box} is not a worker in the inventory`;
  const { reachable, health } = await probe(worker);
  if (!reachable) return putOn ? `${box} does not answer /health` : null;
  // As the play reads it: a worker that does not say it is idle is busy.
  return health?.busy === false ? null : `${box} is busy with a capture`;
}

async function boxesRefusal({ boxes, putOn, waking }: Gates, { readFleet, probe }: GateDeps): Promise<string | null> {
  const fleet = readFleet();
  if (fleet.refusal) return fleet.refusal;
  if (boxes.length >= fleet.workers.length) return "own-nvda.yml must leave at least one worker out";
  const refusals = await Promise.all(boxes.map((box) => boxRefusal(box, fleet.workers.find((worker) => inventoryName(worker.name) === box), putOn && !waking.includes(box), probe)));
  return refusals.filter(Boolean).join("; ") || null;
}

/** Why the run would be refused, or null. */
export async function ownNvdaGates(gates: Gates, deps: GateDeps): Promise<string | null> {
  const { chosen, boxes, change } = gates;
  return recordRefusal(change, deps.ssh) ?? runningRefusal(chosen, boxes, deps.ssh)
    ?? (chosen === "own-nvda.yml" ? boxesRefusal(gates, deps) : null);
}
