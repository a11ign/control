/**
 * WHAT THE CHECKOUT STEP AND THE FOLLOWER SHARE (A11-1246, ADR 0006): both move the one checkout on the control machine, so both take the step's lock and read its
 * records. The paths are relative to a checkout. The step (`fleet-deploy-runs/checkout-step.ts`) writes the records, and this is the follower's reading of them.
 */
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { takeFileLock } from "./lock.ts";

export const STEP_LOCK_FILE = "runs/checkout-step.lock";
/** The runs that have passed the step, whose plays may not have started yet. */
export const PASSED_FILE = "runs/checkout-passed.json";
/** The commit a deploy last put the checkout on. */
export const DEPLOYED_FILE = "runs/checkout-deployed.json";
/** `FLEET_LOCK_PATH`'s place in the checkout, held equal by a test and not imported: `follow.ts` reaches this folder only. */
export const FLEET_LOCK_FILE = "runs/fleet-lock.json";

type Passed = { holder: string; until?: number };
type Claim = { holder: string; expiresAt: number; endedAt?: number };

/** What a file of the step's holds; null when there is none. One that cannot be read or is not JSON throws: it is not evidence that nothing is in it. */
function readRecord(checkout: string, name: string): unknown {
  try { return JSON.parse(readFileSync(join(checkout, name), "utf8")); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The holders of the passed runs that still count, by the step's own rule: while the claim is open in the fleet lock, or, for a run with none, until its `until`. */
export function passedRuns(checkout: string, now: number = Date.now()): string[] {
  const lock = readRecord(checkout, FLEET_LOCK_FILE) as (Claim & { claims?: Claim[] }) | null;
  const claims = lock ? lock.claims ?? [lock] : [];
  const open = claims.filter((claim) => claim.expiresAt > now && claim.endedAt === undefined).map((claim) => claim.holder);
  const passed = (readRecord(checkout, PASSED_FILE) ?? []) as Passed[];
  return passed.filter((run) => run.until === undefined ? open.includes(run.holder) : run.until > now).map((run) => run.holder);
}

export const deployedCommit = (checkout: string): string | null => (readRecord(checkout, DEPLOYED_FILE) as { commit: string } | null)?.commit ?? null;

/** A deploy's commit is taken back once: one that is checked out there again later was not put there by that deploy. */
export const forgetDeployed = (checkout: string): void => rmSync(join(checkout, DEPLOYED_FILE), { force: true });

/** The step's own lock, so that no run passes the step while the tree moves. Null when it was not free within the wait. */
export function takeStepLock(checkout: string, waitSeconds: number): { release: () => void } | null {
  const path = join(checkout, STEP_LOCK_FILE);
  mkdirSync(dirname(path), { recursive: true });
  return takeFileLock(path, waitSeconds);
}
