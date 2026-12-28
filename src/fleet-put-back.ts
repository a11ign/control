/**
 * THE PUT-BACK'S BOOKKEEPING (A11-732), for the live deploy that followed its own run and for `--record-put-back`, which reads a finished
 * run from the control plane (A11-1072). One place, so the two cannot judge a box differently.
 */
import { lastRunOf, readBackBoxes } from "./deploy-read-back.ts";
import { retakeDriftRecord } from "./fleet-drift-refresh.ts";
import { recapBoxes, trialOutcome } from "./fleet-jobs/trial-recap.ts";
import { isInProgress, journalCommand, parseDeployDescription, parseUnitRecord, playUnitName, unitRecordCommand } from "./fleet-play-unit.ts";
import { afterPutBack, parseTrials, readTrialsCommand, withoutBoxes, writeTrialsCommand, type TrialRecord } from "./fleet-trials.ts";
import { ControlPlaneUnread, READ_TIMEOUT_MS, askAgain, whySshFailed, type Clock } from "./ssh-retry.ts";

export const RECORD_PUT_BACK_FLAG = "--record-put-back";
export const RECORD_PUT_BACK_COMMAND = `pnpm run fleet:deploy -- ${RECORD_PUT_BACK_FLAG}`;

/** What `--record-put-back` may stand beside: the flag the npm script itself adds, and pnpm's separator. */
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
 * here that `records` (the trial records on the control plane) holds keeps its record, and the message says so.
 */
export function notReadBackMessage({ log, records }: { log: string; records: Pick<TrialRecord, "box">[] }): string | null {
  const run = lastRunOf(log);
  const served = new Set(readBackBoxes(log));
  const boxes = recapBoxes(run);
  const failed = trialOutcome({ boxes, log: run }).dropped.map(({ box }) => box);
  const unread = boxes.filter((box) => failed.includes(box) || !served.has(box));
  if (unread.length === 0) return null;
  const why = whyNotReadBack({ stopped: unread.filter((box) => !failed.includes(box)), failed });
  const kept = records.map(({ box }) => box).filter((box) => unread.includes(box));
  const keptNote = kept.length ? ` Trial records kept: ${kept.join(", ")}.` : "";
  const next = failed.length ? `Fix ${failed.join(", ")}, then deploy again.` : "Deploy again.";
  return `NOT read back: ${unread.join(", ")}: ${why}${keptNote} ${next}`;
}

/** A finished run without `--trial`: what its journal says, and when it was started. */
export type PutBackRun = { log: string; startedAt: string };

/** `cleared` and `newer` gather across passes (a write whose answer was lost may have landed); `seen` is the last list read. */
type Passes = { cleared: Set<string>; newer: Set<string>; seen: TrialRecord[]; sayNotReadBack: () => void };

/** One reading of the records, and the write that follows from it. */
function clearReadBack({ log, startedAt }: PutBackRun, remote: Remote, passes: Passes) {
  const read = parseTrials(String(remote(readTrialsCommand(), { capture: true, timeoutMs: READ_TIMEOUT_MS })));
  if ("unreadable" in read) return read;
  // A record newer than the run is a trial booked after this put-back: the run's read-backs say nothing about it.
  const isOlder = (record: TrialRecord) => Date.parse(record.startedAt) <= Date.parse(startedAt);
  const readBack = afterPutBack(read.records.filter(isOlder), log).cleared;
  for (const box of afterPutBack(read.records.filter((record) => !isOlder(record)), log).cleared) passes.newer.add(box);
  passes.seen = read.records;
  passes.sayNotReadBack(); // before the write, which may throw: the boxes that were missed are named either way
  if (readBack.length > 0) {
    for (const box of readBack) passes.cleared.add(box);
    remote(writeTrialsCommand(withoutBoxes(read.records, readBack)), { capture: true, timeoutMs: READ_TIMEOUT_MS });
  }
  return read;
}

const notConfirmed = (why: string): string => `the trial records were NOT confirmed as written: the control plane did not answer (${why}). `
  + `When it answers, record the put-back without deploying again: ${RECORD_PUT_BACK_COMMAND}`;

/**
 * A DEPLOY WITHOUT --trial IS THE PUT-BACK: each box read back is on the manifest's core and its worker code, so its trial record goes. A box
 * that failed, was stopped before it reported, or was outside `--limit` keeps its record, and the first two are named. Then the drift record is
 * re-taken (A11-951), after the trial records are written because the check reads them. False when the records were not written.
 */
export async function putBackRecords(run: PutBackRun, remote: Remote, clock: Clock = {}): Promise<boolean> {
  let said = false;
  const passes: Passes = { cleared: new Set(), newer: new Set(), seen: [], sayNotReadBack: () => {
    const message = said ? null : notReadBackMessage({ log: run.log, records: passes.seen });
    if (message) process.stderr.write(`\n  ${message}\n`);
    said ||= message !== null;
  } };
  const { cleared, newer } = passes;
  let read: ReturnType<typeof parseTrials>;
  try {
    // Read, work out and write as ONE piece: writing an earlier pass's list again could undo another command's change.
    read = await askAgain(() => clearReadBack(run, remote, passes), clock);
  } catch (error) {
    if (!(error instanceof ControlPlaneUnread)) throw error;
    passes.sayNotReadBack();
    process.stderr.write(`\n  ${notConfirmed(error.message)}\n`);
    return false;
  }
  passes.sayNotReadBack(); // an unreadable file never reached the one above
  if (newer.size > 0) {
    process.stdout.write(`  trial record kept: ${[...newer].join(", ")} booked after this run started, so this run says nothing about it\n`);
  }
  if (cleared.size > 0) {
    process.stdout.write(`  trial put back: ${[...cleared].join(", ")} read back on the manifest; their trial records are cleared\n`);
  }
  retakeDriftRecord(run.log, remote);
  if (!("unreadable" in read)) return true;
  process.stderr.write(`\n  NOT clearing trial records after the put-back: ${read.unreadable}. Fix the file, then re-run.\n`);
  return false;
}

/** The finished run the control plane still holds, or why there is none to record. */
function recordableRun(answer: string): { invocation: string; startedAt: string } | { refusal: string } {
  const { invocation, active, sub, description } = parseUnitRecord(answer);
  if (!active) return { refusal: "the unit's state could not be read, so there is no finished run to record. Deploy again." };
  if (isInProgress({ active, sub })) return { refusal: "the play is still running. Run this again once it has ended." };
  if (!/^[0-9a-f]{32}$/.test(invocation)) return { refusal: "the control plane holds no finished run of the deploy. Deploy again." };
  const mark = parseDeployDescription(description);
  if (mark === null) return { refusal: "the unit does not say whether its run was a trial or a put-back (it was started by an older command). Deploy again." };
  if (mark.trial) return { refusal: "the last run was a trial, not a put-back. Deploy without --trial to put its boxes back." };
  return { invocation, startedAt: mark.startedAt };
}

const refused = (why: string): number => {
  process.stderr.write(`REFUSING ${RECORD_PUT_BACK_FLAG}: ${why} Nothing was changed.\n`);
  return 2;
};

/** The exit status for the run the control plane holds: 0 read back, 1 not wholly, 2 refused. */
async function recordHeldRun(remote: Remote, clock: Clock): Promise<number> {
  const ask = (command: string) => askAgain(() => String(remote(command, { capture: true, timeoutMs: READ_TIMEOUT_MS })), clock);
  const unit = playUnitName("deploy.yml");
  const run = recordableRun(await ask(unitRecordCommand(unit)));
  if ("refusal" in run) return refused(run.refusal);
  // By the invocation only, never the unit's whole history: an older run's read-backs are no evidence about this one.
  const log = await ask(journalCommand(unit, run.invocation));
  if (recapBoxes(lastRunOf(log)).length === 0) {
    process.stderr.write("\n  NOT recorded: the journal of that run holds no PLAY RECAP that names a box. Deploy again.\n");
    return 1;
  }
  process.stdout.write(`  recording the put-back started ${run.startedAt}\n`);
  const recorded = await putBackRecords({ log, startedAt: run.startedAt }, remote, clock);
  return recorded && notReadBackMessage({ log, records: [] }) === null ? 0 : 1;
}

/** `--record-put-back`: the bookkeeping of the last put-back, from the control plane's own journal. It starts no play and changes no box. */
export async function recordPutBack(argv: string[], remote: Remote, clock: Clock = {}): Promise<number> {
  const others = argv.filter((arg) => !STANDS_WITH.includes(arg));
  if (others.length > 0) return refused(`it stands alone, and was given ${others.join(" ")}.`);
  try {
    return await recordHeldRun(remote, clock);
  } catch (error) {
    const why = error instanceof ControlPlaneUnread ? error.message : whySshFailed(error);
    process.stderr.write(`\n  NOT recorded: asking the control plane failed (${why}).\n`);
    return 1;
  }
}
