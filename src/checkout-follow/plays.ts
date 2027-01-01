import { spawnSync } from "node:child_process";
import { StepFailure } from "./failure.ts";

/**
 * The plays `fleet-playbook.ts` can start, by the name their unit carries. Ansible loads task files lazily, so a tree moved under one changes it mid-run. A copy of
 * `LAUNCHABLE_PLAYBOOK_NAMES`, held equal by a test and not imported: the import would pull in auto-off's whole closure, installed packages included.
 */
export const PLAYS_THAT_HOLD_THE_CHECKOUT = ["deploy", "sleep", "provision-role", "recover", "inventory-install",
  "control-host-install", "os-rollback", "collect-logs", "patch", "freeze", "freeze-proof", "display-power", "own-nvda"];

/** A deploy of named boxes has a unit of its own (A11-1094), `a11y-fleet-deploy-<run id>`, which no list of names holds. */
export const BOX_DEPLOY_UNITS = "a11y-fleet-deploy-*.service";

/** `lab:pipeline` deploys a branch as its first stage and runs its later stages from this same checkout. */
const PIPELINE_UNITS = "a11y-pipeline-*.service";

/** The running plays' units, by name. */
export const playsInFlight = (): string[] =>
  runningUnits([...PLAYS_THAT_HOLD_THE_CHECKOUT.map((name) => `a11y-fleet-${name}.service`), BOX_DEPLOY_UNITS]);

export const pipelinesInFlight = (): string[] => runningUnits([PIPELINE_UNITS]);

/** `active (exited)`, which a finished unit leaves behind, is not one of the states asked for. Throws when systemd cannot be asked. */
function runningUnits(names: string[]): string[] {
  const asked = spawnSync("systemctl", ["list-units", "--no-legend", "--plain", "--state=running,activating,deactivating,reloading", ...names], { encoding: "utf8" });
  if (asked.error || asked.status !== 0) {
    throw new StepFailure("plays", `systemd could not say whether a play is running: ${asked.error?.message ?? (asked.stderr.trim() || `systemctl exited ${asked.status}`)}`);
  }
  return asked.stdout.split("\n").map((line) => line.trim().split(/\s+/)[0]!).filter(Boolean);
}
