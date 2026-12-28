/**
 * `pnpm run fleet:own-nvda` (A11-1094): put our NVDA on named boxes, or take it off (`--off`), for a ticket that `--owner` names. It is `fleet-playbook.ts`
 * running `ansible/own-nvda.yml`, which leases the boxes, refuses one that another ticket holds, and records the build in the box's trial record.
 *
 * With `--trial` it does both halves of a trial under ONE lease: the trial worker (`deploy.yml --trial`), then our NVDA, so no other ticket gets the boxes
 * in between.
 *
 * ```
 * pnpm run fleet:own-nvda -- --owner=A11-932 --limit=a11y-worker-7
 * pnpm run fleet:own-nvda -- --owner=A11-932 --limit=a11y-worker-7 --trial=@a11ign/screenreader-worker@0.30.7
 * pnpm run fleet:own-nvda -- --off --owner=A11-932 --limit=a11y-worker-7
 * ```
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { flagValue } from "./worker-fleet-carried.ts";
import { parseOwner } from "./fleet-jobs/trial.ts";
import { ownNvdaRun } from "./fleet-deploy-runs/own-nvda.ts";
import { deployLeaseId, deployLeaseTtlMs, releaseDeployLease, takeOverSsh } from "./fleet-leases/deploy-lease.ts";
import { sshToControlPlane } from "./control-plane-fleet.ts";

const DISPATCHER = fileURLToPath(new URL("./fleet-playbook.ts", import.meta.url));
/** Both plays, each watched for its own half hour. */
const BOTH_PLAYS_MS = 60 * 60_000;
/** Exit statuses after which no play is left on the boxes: it succeeded, was refused, or ended having failed on some or all of them. */
const NO_PLAY_LEFT = [0, 1, 2, 3, 6];

const DEPLOY_ONLY = ["--trial=", "--trial-core=", "--trial-nvda="];
const OWN_NVDA_ONLY = ["--off", "--own-nvda-pin="];

const without = (args: string[], flags: string[]): string[] => args.filter((arg) => !flags.some((flag) => (flag.endsWith("=") ? arg.startsWith(flag) : arg === flag)));

export type OwnNvdaDeps = {
  /** `fleet-playbook.ts` with these arguments; its exit status. */
  play: (args: string[]) => number;
  remote: (command: string, options?: { capture?: boolean; timeoutMs?: number }) => unknown;
  say: (line: string) => void;
};

const REAL_DEPS: OwnNvdaDeps = {
  // A play stopped by a signal has no status, and may still be running: it reads as ssh's failure does.
  play: (args) => spawnSync(process.execPath, [DISPATCHER, ...args], { stdio: "inherit" }).status ?? 255,
  remote: (command, options) => sshToControlPlane(command, { capture: true, ...options }),
  say: (line) => process.stderr.write(line),
};

/** What refuses the command before anything is leased. */
function refusalOf(args: string[]): string | null {
  if (args.some((arg) => arg === "--wait" || arg.startsWith("--wait="))) return "refusing --wait: our NVDA is put on boxes that are free now.";
  if (flagValue(args, "trial") === undefined) return null;
  if (args.includes("--off")) return "refusing --off with --trial: a trial is put back with `pnpm run fleet:deploy`, our NVDA taken off with `--off` alone.";
  if (flagValue(args, "lease") !== undefined) return "refusing --lease with --trial: this command takes the one lease both plays run under.";
  const owner = parseOwner(flagValue(args, "owner"));
  if ("refusal" in owner) return `refusing ${owner.refusal}`;
  const boxes = flagValue(args, "limit");
  if (!boxes || boxes === "a11y_workers") return "refusing without --limit=<boxes>: the lease is taken on each box named.";
  // The second play would refuse it only after the trial worker had been deployed.
  const run = ownNvdaRun({ owner: owner.owner, off: false, pinPath: flagValue(args, "own-nvda-pin") });
  return "refusal" in run ? run.refusal : null;
}

export function ownNvdaCommand(args: string[], { play, remote, say }: OwnNvdaDeps = REAL_DEPS): number {
  const refusal = refusalOf(args);
  if (refusal) {
    say(`${refusal}\n`);
    return 2;
  }
  const ownNvdaArgs = ["--playbook=own-nvda.yml", ...without(args, DEPLOY_ONLY)];
  if (flagValue(args, "trial") === undefined) return play(ownNvdaArgs);
  const owner = flagValue(args, "owner")!;
  const id = deployLeaseId(owner);
  const lease = takeOverSsh({ id, owner, boxes: flagValue(args, "limit")!.split(","), ttlMs: deployLeaseTtlMs(BOTH_PLAYS_MS) }, remote);
  if (!lease.ok) {
    say(`REFUSING: the boxes could not all be leased: ${lease.reason}. Nothing was started.\n`);
    return 2;
  }
  const deployed = play(["--playbook=deploy.yml", ...without(args, OWN_NVDA_ONLY), `--lease=${id}`]);
  const status = deployed === 0 ? play([...ownNvdaArgs, `--lease=${id}`]) : deployed;
  if (deployed !== 0) say(`  our NVDA was NOT put on: the trial worker's deploy exited ${deployed}. Run this again without --trial for the boxes that took it.\n`);
  if (NO_PLAY_LEFT.includes(status)) releaseDeployLease(id, remote, say);
  else say(`  a play may still be on the boxes (exit ${status}): the lease ${id} is left to lapse.\n`);
  return status;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = ownNvdaCommand(process.argv.slice(2).filter((arg) => arg !== "--"));
