/**
 * WHAT A PUT-BACK THAT STOPPED LEAVES, AND THE COMMAND THAT FINISHES IT (A11-1154), read from the trial records on the control machine.
 */
import { NO_WORKER_TRIAL, parseTrials, readTrialsCommand, type TrialRecord } from "../fleet-trials.ts";
import { flagValue } from "../worker-fleet-carried.ts";

/** What this run was given that the next one needs too: without them the copied line can be refused. */
const KEPT_FLAGS = ["--allow-offline=", "--allow-hold=", "--layer-ref=", "--ref="];

export function putBackCommand(args: string[]): string {
  const kept = args.filter((arg) => KEPT_FLAGS.some((flag) => arg.startsWith(flag)));
  return [`pnpm run fleet:own-nvda -- --put-back --owner=${flagValue(args, "owner")} --limit=${flagValue(args, "limit")}`, ...kept, "--allow-protocol-change"].join(" ");
}

export type Stopped = {
  /** The command's own arguments. */
  args: string[]; status: number;
  /** What did not succeed: the gates, or a play. Only after `own-nvda.yml` has this put-back done the worker's part. */
  play: "gates" | "deploy.yml" | "own-nvda.yml";
  /** Whether a play may still be on the boxes. */
  playLeft: boolean;
};

function boxLine(box: string, record: TrialRecord | undefined, owner: string): string {
  if (!record) return `  ${box}: no trial record of ${owner} names it\n`;
  const trial = record.release !== NO_WORKER_TRIAL;
  const on = [...(trial ? [`the trial worker ${record.release}`] : []), ...(record.ownNvda ? [`our NVDA ${record.ownNvda}`] : [])];
  return `  ${box}: ${trial ? "" : "the released worker is back; "}still on it: ${[...on, `the trial record of ${owner}`].join(", ")}\n`;
}

function boxLines({ args, play }: Stopped, remote: (command: string, options?: { capture?: boolean }) => unknown): string {
  const owner = flagValue(args, "owner")!;
  const boxes = flagValue(args, "limit")!.split(",");
  let why: string;
  try {
    const read = parseTrials(String(remote(readTrialsCommand(), { capture: true })));
    if ("records" in read) return boxes.map((box) => boxLine(box, read.records.find((record) => record.box === box && record.owner === owner), owner)).join("");
    why = read.unreadable;
  } catch (cause) {
    why = (cause as Error).message;
  }
  const undone = play === "own-nvda.yml" ? "taking our NVDA off" : "putting the released worker back and taking our NVDA off";
  return `  what is on ${boxes.join(", ")} could not be read (${why}). Not done by this put-back: ${undone}.\n`;
}

export function leftOnMessage(stopped: Stopped, remote: (command: string, options?: { capture?: boolean }) => unknown): string {
  const next = stopped.playLeft ? "A play may still be on the boxes. Once it has ended, finish with" : "Finish it with";
  return `  the boxes are NOT all back (${stopped.play}, exit ${stopped.status}).\n${boxLines(stopped, remote)}${next}: ${putBackCommand(stopped.args)}\n`;
}
