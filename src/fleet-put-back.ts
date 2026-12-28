/**
 * THE PUT-BACK'S BOOKKEEPING (A11-732), for the live deploy that followed its own run and for `--record-put-back`, which reads a finished
 * run from the control plane (A11-1072). One place, so the two cannot judge a box differently.
 */
import { lastRunOf, readBackBoxes } from "./deploy-read-back.ts";
import { TrialsKeptChanging, changeTrials } from "./fleet-deploy-runs/trial-records.ts";
import { chooseRuns, type ChosenRun } from "./fleet-deploy-runs/put-back-runs.ts";
import { retakeDriftRecordFor } from "./fleet-drift-refresh.ts";
import { recapBoxes, trialOutcome } from "./fleet-jobs/trial-recap.ts";
import { BOX_NAME, deployRunsCommand, journalCommand, playUnitName } from "./fleet-play-unit.ts";
import { afterPutBack, deployedAndReadBack, withoutWorkerTrials, type TrialRecord, type TrialsRead } from "./fleet-trials.ts";
import { ControlPlaneUnread, READ_TIMEOUT_MS, askAgain, whySshFailed, type Clock } from "./ssh-retry.ts";

export const RECORD_PUT_BACK_FLAG = "--record-put-back";
export const RECORD_PUT_BACK_COMMAND = `pnpm run fleet:deploy -- ${RECORD_PUT_BACK_FLAG}`;

const LIMIT_PREFIX = "--limit=";
const WHOLE_FLEET = "a11y_workers";

/** What `--record-put-back` may stand beside: the flag the npm script itself adds, pnpm's separator, and `--limit=<boxes>`. */
const STANDS_WITH = [RECORD_PUT_BACK_FLAG, "--playbook=deploy.yml", "--"];

type Remote = (command: string, options?: { capture?: boolean; timeoutMs?: number }) => unknown;

/** Why those boxes were not read back: stopped by the play ending, failed themselves, or both. */
function whyNotReadBack({ stopped, failed }: { stopped: string[]; failed: string[] }): string {
  const count = stopped.length + failed.length;
  const [they, their] = count === 1 ? ["it", "it serves"] : ["they", "they serve"];
  const soThey = `so ${they} may still run the code ${they} had.`;
  if (stopped.length === 0) return `the deploy failed there, ${soThey}`;
  if (failed.length === 0) return `the play ended before it reported what ${their}, ${soThey}`;
  const others = stopped.length === 1 ? "the other serves" : "the others serve";
  return `the deploy failed on ${failed.join(", ")} and the play ended before it reported what ${others}, ${soThey}`;
}

/**
 * What to say about the boxes in the last run's recap that the deploy did not read back (A11-846), or null when it read back every one. A box named
 * here that `records` (the trial records on the control plane) holds keeps its record, and the message says so. With `only`, those boxes are asked
 * about instead of the recap's, so one the run never reached is named too.
 */
export function notReadBackMessage({ log, records, only }: { log: string; records: Pick<TrialRecord, "box">[]; only?: string[] }): string | null {
  const run = lastRunOf(log);
  const served = new Set(readBackBoxes(log));
  const boxes = only ?? recapBoxes(run);
  const failed = trialOutcome({ boxes, log: run }).dropped.map(({ box }) => box);
  const unread = boxes.filter((box) => failed.includes(box) || !served.has(box));
  if (unread.length === 0) return null;
  const why = whyNotReadBack({ stopped: unread.filter((box) => !failed.includes(box)), failed });
  const kept = records.map(({ box }) => box).filter((box) => unread.includes(box));
  const keptNote = kept.length ? ` Trial records kept: ${kept.join(", ")}.` : "";
  const next = failed.length ? `Fix ${failed.join(", ")}, then deploy again.` : "Deploy again.";
  return `NOT read back: ${unread.join(", ")}: ${why}${keptNote} ${next}`;
}

/** A finished run without `--trial`: what its journal says, and when it was started. `boxes` keeps the bookkeeping to those boxes. */
export type PutBackRun = { log: string; startedAt: string; boxes?: string[] };

/** `cleared` and `newer` gather across passes (a write whose answer was lost may have landed); `seen` is the last list read. */
type Passes = { cleared: Set<string>; newer: Set<string>; seen: TrialRecord[]; sayNotReadBack: () => void };

/** One reading of the records, and the write that follows from it. */
function clearReadBack({ log, startedAt, boxes }: PutBackRun, remote: Remote, passes: Passes): TrialsRead {
  let attempted: string[] = [];
  return changeTrials(remote, (records) => {
    // Asked again only when the last write was refused: what it would have cleared was not.
    for (const box of attempted) passes.cleared.delete(box);
    attempted = [];
    const asked = boxes ? records.filter((record) => boxes.includes(record.box)) : records;
    // A record newer than the run is a trial booked after this put-back: the run's read-backs say nothing about it.
    const isOlder = (record: TrialRecord) => Date.parse(record.startedAt) <= Date.parse(startedAt);
    const readBack = afterPutBack(asked.filter(isOlder), log).cleared;
    for (const box of afterPutBack(asked.filter((record) => !isOlder(record)), log).cleared) passes.newer.add(box);
    passes.seen = records;
    passes.sayNotReadBack(); // before the write, which may throw: the boxes that were missed are named either way
    if (readBack.length === 0) return null;
    // Counted before the write, which may land and lose its answer.
    attempted = readBack.filter((box) => !passes.cleared.has(box));
    for (const box of readBack) passes.cleared.add(box);
    return withoutWorkerTrials(records, readBack);
  }, { timeoutMs: READ_TIMEOUT_MS });
}

const recordCommand = (boxes?: string[]): string => boxes ? `${RECORD_PUT_BACK_COMMAND} ${LIMIT_PREFIX}${boxes.join(",")}` : RECORD_PUT_BACK_COMMAND;

const notConfirmed = (why: string, boxes?: string[]): string => `the trial records were NOT confirmed as written: the control plane did not answer (${why}). `
  + `When it answers, record the put-back without deploying again: ${recordCommand(boxes)}`;

/**
 * A DEPLOY WITHOUT --trial IS THE PUT-BACK: each box read back is on the manifest's core and its worker code, so its trial record goes. A box
 * that failed, was stopped before it reported, or was outside `--limit` keeps its record, and the first two are named. Then the drift record is
 * re-taken (A11-951), after the trial records are written because the check reads them. False when the records were not written.
 */
export async function putBackRecords(run: PutBackRun, remote: Remote, clock: Clock = {}): Promise<boolean> {
  let said = false;
  const passes: Passes = { cleared: new Set(), newer: new Set(), seen: [], sayNotReadBack: () => {
    const message = said ? null : notReadBackMessage({ log: run.log, records: passes.seen, only: run.boxes });
    if (message) process.stderr.write(`\n  ${message}\n`);
    said ||= message !== null;
  } };
  const { cleared, newer } = passes;
  let read: TrialsRead;
  try {
    // Read, work out and write as ONE piece: `changeTrials` writes only over what it read, so another command's change is never undone.
    read = await askAgain(() => clearReadBack(run, remote, passes), clock);
  } catch (error) {
    if (!(error instanceof ControlPlaneUnread) && !(error instanceof TrialsKeptChanging)) throw error;
    passes.sayNotReadBack();
    process.stderr.write(error instanceof TrialsKeptChanging
      ? `\n  the trial records were NOT written: ${error.message}. Record the put-back without deploying again: ${recordCommand(run.boxes)}\n`
      : `\n  ${notConfirmed(error.message, run.boxes)}\n`);
    return false;
  }
  passes.sayNotReadBack(); // an unreadable file never reached the one above
  if (newer.size > 0) {
    process.stdout.write(`  trial record kept: ${[...newer].join(", ")} booked after this run started, so this run says nothing about it\n`);
  }
  if (cleared.size > 0) {
    process.stdout.write(`  trial put back: ${[...cleared].join(", ")} read back on the manifest; their trial records are cleared\n`);
  }
  retakeDriftRecordFor(deployedAndReadBack(run.boxes ?? recapBoxes(lastRunOf(run.log)), run.log), remote);
  if (!("unreadable" in read)) return true;
  process.stderr.write(`\n  NOT clearing trial records after the put-back: ${read.unreadable}. Fix the file, then re-run.\n`);
  return false;
}

const refused = (why: string): number => {
  process.stderr.write(`REFUSING ${RECORD_PUT_BACK_FLAG}: ${why} Nothing was changed.\n`);
  return 2;
};

type Ask = (command: string) => Promise<string>;

/** One run's bookkeeping, from its journal: 0 read back, 1 not wholly. */
async function recordRun({ invocation, startedAt, boxes }: ChosenRun, ask: Ask, remote: Remote, clock: Clock): Promise<number> {
  // By the invocation only, never the unit's whole history: an older run's read-backs are no evidence about this one.
  const log = await ask(journalCommand(playUnitName("deploy.yml"), invocation));
  if (recapBoxes(lastRunOf(log)).length === 0) {
    process.stderr.write("\n  NOT recorded: the journal of that run holds no PLAY RECAP that names a box. Deploy again.\n");
    return 1;
  }
  process.stdout.write(`  recording the put-back started ${startedAt}${boxes ? ` on ${boxes.join(", ")}` : ""}\n`);
  const recorded = await putBackRecords({ log, startedAt, boxes }, remote, clock);
  return recorded && notReadBackMessage({ log, records: [], only: boxes }) === null ? 0 : 1;
}

/** The exit status for the runs the control plane holds: 0 read back, 1 not wholly, 2 refused. */
async function recordHeldRuns(boxes: string[] | null, remote: Remote, clock: Clock): Promise<number> {
  const ask: Ask = (command) => askAgain(() => String(remote(command, { capture: true, timeoutMs: READ_TIMEOUT_MS })), clock);
  const boxesInJournal = async (invocation: string) => recapBoxes(lastRunOf(await ask(journalCommand(playUnitName("deploy.yml"), invocation))));
  const chosen = await chooseRuns({ answer: await ask(deployRunsCommand()), boxes, boxesInJournal, command: recordCommand });
  if ("refusal" in chosen) return refused(chosen.refusal);
  let status = 0;
  for (const run of chosen.runs) status = Math.max(status, await recordRun(run, ask, remote, clock));
  return status;
}

/** The boxes `--limit` names, null for the whole fleet, or why the flag cannot be read. */
function limitedBoxes(limits: string[]): { boxes: string[] | null } | { refusal: string } {
  if (limits.length === 0) return { boxes: null };
  const value = limits[0]!.slice(LIMIT_PREFIX.length);
  const boxes = value.split(",");
  if (limits.length > 1 || !boxes.every((box) => BOX_NAME.test(box))) return { refusal: `it takes one ${LIMIT_PREFIX}<box>[,<box>...], and was given ${limits.join(" ")}.` };
  return { boxes: value === WHOLE_FLEET ? null : boxes };
}

/** `--record-put-back`: the bookkeeping of a finished put-back, from the control plane's own journal. It starts no play and changes no box. */
export async function recordPutBack(argv: string[], remote: Remote, clock: Clock = {}): Promise<number> {
  const others = argv.filter((arg) => !STANDS_WITH.includes(arg) && !arg.startsWith(LIMIT_PREFIX));
  if (others.length > 0) return refused(`it stands alone or beside ${LIMIT_PREFIX}, and was given ${others.join(" ")}.`);
  const limit = limitedBoxes(argv.filter((arg) => arg.startsWith(LIMIT_PREFIX)));
  if ("refusal" in limit) return refused(limit.refusal);
  try {
    return await recordHeldRuns(limit.boxes, remote, clock);
  } catch (error) {
    const why = error instanceof ControlPlaneUnread ? error.message : whySshFailed(error);
    process.stderr.write(`\n  NOT recorded: asking the control plane failed (${why}).\n`);
    return 1;
  }
}
