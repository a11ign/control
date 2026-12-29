/**
 * WHAT EACH PLAY OF `fleet:own-nvda` IS GIVEN (A11-1134). Each takes a list of the flags it takes, never a list of flags to drop: a flag added to the
 * command reached `own-nvda.yml`, which refused it, after the worker had already been deployed.
 */
import { parseOwner, parseTrialSpec } from "../fleet-jobs/trial.ts";
import { flagValue } from "../worker-fleet-carried.ts";

export type Mode = "trial" | "put-on" | "put-back" | "off";

export const modeOf = (args: string[]): Mode => {
  if (args.includes("--put-back")) return "put-back";
  if (args.includes("--off")) return "off";
  return flagValue(args, "trial") === undefined ? "put-on" : "trial";
};

const BOXES = ["--owner=", "--limit=", "--ref="];
/** Accepted everywhere, so that a command already written down keeps working: consent for a deploy, which a run without one has no use for. */
const CONSENT = ["--allow-offline=", "--allow-protocol-change"];
const BUILD = ["--own-nvda-pin=", "--own-nvda-run="];

const TAKES: Record<Mode, string[]> = {
  trial: [...BOXES, ...CONSENT, ...BUILD, "--allow-hold=", "--trial=", "--trial-core=", "--trial-nvda="],
  "put-on": [...BOXES, ...CONSENT, ...BUILD, "--lease="],
  "put-back": [...BOXES, ...CONSENT, "--put-back", "--allow-hold=", "--layer-ref="],
  off: [...BOXES, ...CONSENT, "--off", "--lease="],
};

const SAID: Record<Mode, string> = { trial: "with --trial", "put-on": "without --trial", "put-back": "with --put-back", off: "with --off" };

const matches = (arg: string, flags: string[]): boolean => flags.some((flag) => (flag.endsWith("=") ? arg.startsWith(flag) : arg === flag));

/** Which of the flags that say what the command does were given together, or null. */
function clash(args: string[]): string | null {
  const asked = [args.includes("--off") && "--off", args.includes("--put-back") && "--put-back", flagValue(args, "trial") !== undefined && "--trial"].filter(Boolean);
  if (asked.length > 1) return `refusing ${asked.join(" with ")}: a run puts on a trial, puts it all back, or takes off our NVDA alone.`;
  const run = flagValue(args, "own-nvda-run");
  if (run === undefined) return null;
  if (!/^[0-9]+$/.test(run)) return `refusing --own-nvda-run=${run}: a workflow run id, digits only.`;
  const other = [flagValue(args, "own-nvda-pin") !== undefined && "--own-nvda-pin", args.includes("--off") && "--off", args.includes("--put-back") && "--put-back"].find(Boolean);
  return other ? `refusing --own-nvda-run with ${other}: it names the build to put on.` : null;
}

/** What the command line alone shows to be wrong, or null. */
export function commandRefusal(args: string[]): string | null {
  if (args.some((arg) => arg === "--wait" || arg.startsWith("--wait="))) return "refusing --wait: our NVDA is put on boxes that are free now.";
  const combined = clash(args);
  if (combined) return combined;
  const mode = modeOf(args);
  const stray = args.find((arg) => !matches(arg, TAKES[mode]));
  if (stray) return `refusing ${stray}: fleet:own-nvda does not take it ${SAID[mode]}.`;
  const trial = flagValue(args, "trial");
  const spec = trial === undefined ? null : parseTrialSpec(trial);
  if (spec && "refusal" in spec) return `refusing ${spec.refusal}`;
  const owner = parseOwner(flagValue(args, "owner"));
  if ("refusal" in owner) return `refusing ${owner.refusal}`;
  const boxes = flagValue(args, "limit");
  return !boxes || boxes === "a11y_workers" ? "refusing without --limit=<boxes>: the lease is taken on each box named." : null;
}

export type OwnNvdaPlay = { off?: boolean; pinPath?: string | undefined; dir?: string | undefined; lease?: string | undefined; waitMinutes?: number; preflight?: boolean };

export function ownNvdaPlayArgs(args: string[], { off, pinPath, dir, lease, waitMinutes, preflight }: OwnNvdaPlay): string[] {
  return ["--playbook=own-nvda.yml", ...args.filter((arg) => matches(arg, BOXES)), ...(off ? ["--off"] : []),
    ...(pinPath ? [`--own-nvda-pin=${pinPath}`] : []), ...(dir ? [`--own-nvda-dir=${dir}`] : []), ...(lease ? [`--lease=${lease}`] : []),
    ...(waitMinutes ? [`--wait=${waitMinutes}`] : []), ...(preflight ? ["--preflight"] : [])];
}

/** `deploy.yml`, with `--trial` or as the put-back. It refuses `--owner` without one. `--own-nvda-follows` says the next play replaces or removes the add-on. */
export function deployArgs(args: string[], { lease, preflight }: { lease: string; preflight?: boolean }): string[] {
  const dropped = ["--put-back", ...BUILD, ...(modeOf(args) === "put-back" ? ["--owner="] : [])];
  return ["--playbook=deploy.yml", ...args.filter((arg) => !matches(arg, dropped)), `--lease=${lease}`, "--own-nvda-follows", ...(preflight ? ["--preflight"] : [])];
}
