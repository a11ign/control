/**
 * WHICH RUN `--record-put-back` RECORDS, when systemd holds more than one deploy (A11-1094). It never guesses: with `--limit` it takes, for each box,
 * the latest run that named the box or was for the whole fleet; without it, the one finished put-back that is held. PURE but for the journal read.
 */
import { OWN_NVDA_DESCRIPTION, isInProgress, parseDeployDescription, parseDeployRuns, type DeployMark, type UnitState } from "../fleet-play-unit.ts";

export type ChosenRun = { invocation: string; startedAt: string; boxes?: string[] };
type Choice = { runs: ChosenRun[] } | { refusal: string };

type Held = { state: UnitState; mark: DeployMark | null; running: boolean };

const UNMARKED = "the unit does not say whether its run was a trial or a put-back (it was started by an older command). Deploy again.";
const STILL_RUNNING = "the play is still running. Run this again once it has ended.";
const NO_FINISHED_RUN = "the control plane holds no finished run of the deploy. Deploy again.";

/** A run that says nothing of its start sorts as the newest while it runs, since nothing shows it is older, and as the oldest once ended. */
function startedMs({ mark, running }: Held): number {
  if (mark) return Date.parse(mark.startedAt);
  return running ? Infinity : -Infinity;
}

const latest = (runs: Held[]): Held | undefined => [...runs].sort((a, b) => startedMs(b) - startedMs(a))[0];

/** Why this run cannot be recorded, or null when it can. */
function whyNot({ mark, running }: Held): string | null {
  if (running) return STILL_RUNNING;
  if (mark === null) return UNMARKED;
  return mark.trial ? "the last run was a trial, not a put-back. Deploy without --trial to put its boxes back." : null;
}

const chosenRun = ({ state, mark }: Held, boxes?: string[]): ChosenRun => ({ invocation: state.invocation, startedAt: mark!.startedAt, ...(boxes ? { boxes } : {}) });

/** For each box its latest run; boxes that share one are recorded together. One box that cannot be recorded refuses the whole command. */
function runsFor(boxes: string[], held: Held[]): Choice {
  const picked = new Map<Held, string[]>();
  for (const box of boxes) {
    // A run without boxes was for the whole fleet. One without a mark could be anybody's, so it counts only while it runs.
    const run = latest(held.filter(({ mark, running }) => mark ? mark.boxes?.includes(box) ?? true : running));
    if (!run) return { refusal: held.some(({ mark }) => !mark) ? UNMARKED : `no run of the deploy that the control plane holds names ${box}. Deploy again.` };
    const why = whyNot(run);
    if (why) return { refusal: `for ${box}, ${why}` };
    picked.set(run, [...picked.get(run) ?? [], box]);
  }
  return { runs: [...picked].map(([run, named]) => chosenRun(run, named)) };
}

/** The one finished put-back, or the command for each when there are several. */
async function onlyRun(held: Held[], { boxesInJournal, command }: Pick<Question, "boxesInJournal" | "command">): Promise<Choice> {
  const putBacks = held.filter((run) => !run.running && run.mark?.trial === false);
  // A put-back still running counts: whoever started it must not be told theirs was recorded when another's was.
  const mayBeOthers = held.some((run) => run.running && run.mark?.trial !== true);
  if (putBacks.length === 0) return { refusal: whyNot(latest(held)!)! };
  if (putBacks.length === 1 && !mayBeOthers) return { runs: [chosenRun(putBacks[0]!)] };
  const commands: string[] = [];
  for (const run of putBacks) {
    const boxes = run.mark!.boxes ?? await boxesInJournal(run.state.invocation);
    if (boxes.length) commands.push(`  ${command(boxes)}    (started ${run.mark!.startedAt})`);
  }
  return { refusal: `more than one put-back may be meant, and it does not guess. Say which boxes:\n${commands.join("\n")}\n ` };
}

export type Question = {
  /** `deployRunsCommand`'s answer. */
  answer: string;
  /** The boxes of `--limit`, or null without one. */
  boxes: string[] | null;
  boxesInJournal: (invocation: string) => Promise<string[]>;
  command: (boxes: string[]) => string;
};

export async function chooseRuns({ answer, boxes, boxesInJournal, command }: Question): Promise<Choice> {
  const states = parseDeployRuns(answer);
  if (states.length === 0 || states.some(({ active }) => !active)) return { refusal: "the unit's state could not be read, so there is no finished run to record. Deploy again." };
  const held = states.filter(({ description }) => !description.startsWith(OWN_NVDA_DESCRIPTION)).map((state) => ({ state, mark: parseDeployDescription(state.description), running: isInProgress(state) }))
    // A unit that never ran answers too, with no invocation.
    .filter(({ state, running }) => running || /^[0-9a-f]{32}$/.test(state.invocation));
  if (held.length === 0) return { refusal: NO_FINISHED_RUN };
  return boxes ? runsFor(boxes, held) : onlyRun(held, { boxesInJournal, command });
}
