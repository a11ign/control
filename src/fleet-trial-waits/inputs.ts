/**
 * WHAT THE IDLE-TRIAL DECISION IS MADE FROM, read on the control plane (A11-1092): the inventory, the drift and trial records, the sweep's record, the live
 * ledger and every job. Anything that cannot be read THROWS, so that no decision is made on half of it: a box nobody can read about is never idle.
 * The power-off's records (`readAsleepHere`) are the exception: unread, they let the sweep's finding stand (`leaseBoxes`).
 */
import { existsSync } from "node:fs";
import { idleFleetOf } from "../fleet-jobs/idle-boxes.ts";
import type { IdleFleet } from "../fleet-jobs/idle-boxes.ts";
import { leaseBoxes } from "../fleet-jobs/lease-boxes.ts";
import { readAsleepHere } from "../fleet-asleep/here.ts";
import type { AsleepRead } from "../fleet-asleep/asleep.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { driftReader } from "../fleet-jobs/drift.ts";
import { JobStore } from "../fleet-jobs/store.ts";
import { storeDirFromEnv } from "../fleet-jobs/paths.ts";
import { isTerminal } from "../fleet-jobs/types.ts";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import { ledgerDirFromEnv, ledgerPathIn } from "../fleet-leases/paths.ts";
import { readControlPlaneFleet } from "../control-plane-fleet.ts";
import { SINCE_RECORD_PATH, readSinceFile } from "../fleet-since.ts";
import type { SinceRead } from "../fleet-since.ts";
import { readTrialsHere } from "../fleet-trials-here.ts";
import type { Inputs, Job } from "./decide.ts";

export type Sources = {
  store: JobStore;
  ledger: LeaseLedger;
  idleFleet: () => IdleFleet;
  sweep: () => SinceRead;
  asleep: () => AsleepRead;
};

/** Every job. A request or a state that cannot be read may be the one that makes a box used, unless the service has already ended that job. */
function readJobs(store: JobStore): Job[] {
  if (!existsSync(store.dir)) throw new Error(`there is no job store at ${store.dir}`);
  return store.list().flatMap((id): Job[] => {
    const request = store.readRequest(id);
    if (request === null) return []; // a submit still in flight is not a job yet (`JobStore.writeRequest`)
    const state = store.readState(id);
    if (!request.ok) {
      if (state?.ok && isTerminal(state.value.state)) return [];
      throw new Error(`${id}: ${request.reason}`);
    }
    if (state !== null && !state.ok) throw new Error(`${id}: ${state.reason}`);
    return [{ id, request: request.value, state: state?.value ?? null, cancelled: store.isCancelled(id) }];
  });
}

export function readInputs({ store, ledger, idleFleet, sweep, asleep }: Sources): Inputs {
  const fleet = idleFleet();
  const live = ledger.live();
  if (!live.ok) throw new Error(live.reason);
  return { fleet, boxes: leaseBoxes(fleet, sweep(), asleep()), ledger: live.ledger, jobs: readJobs(store) };
}

function inventoryBoxes(): IdleFleet["boxes"] {
  const { workers, refusal } = readControlPlaneFleet();
  if (refusal !== null) throw new Error(refusal);
  return workers;
}

/** Where the power-off keeps its records. Named in full: `remote.ts` runs from the job service's own checkout, whose `runs/` does not hold them. */
export const asleepCheckoutOf = (env: NodeJS.ProcessEnv): string => env.A11Y_FLEET_ASLEEP_CHECKOUT ?? CONTROL_PLANE_CHECKOUT_PATH;

/** The control plane's own records, unless a test names others in the environment. `inventory` is for a process that already keeps its own reading. */
export function sourcesHere(env: NodeJS.ProcessEnv = process.env, inventory: () => IdleFleet["boxes"] = inventoryBoxes): Sources {
  return {
    store: new JobStore(storeDirFromEnv(env)),
    ledger: new LeaseLedger(ledgerPathIn(ledgerDirFromEnv(env))),
    idleFleet: () => idleFleetOf(inventory(), driftReader(env.A11Y_FLEET_DRIFT_FILE)(), readTrialsHere(env.A11Y_FLEET_TRIALS_FILE)),
    sweep: () => readSinceFile(env.A11Y_FLEET_SINCE_FILE ?? SINCE_RECORD_PATH),
    asleep: () => readAsleepHere(asleepCheckoutOf(env), env.A11Y_FLEET_SINCE_FILE ?? SINCE_RECORD_PATH),
  };
}
