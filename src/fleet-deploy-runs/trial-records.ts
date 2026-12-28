/**
 * A CHANGE TO `trials.json` ONLY LANDS ON THE TEXT IT WAS WORKED OUT FROM (A11-1094). The file is read, changed and written over separate ssh calls, so
 * of two deploys that end together the later write dropped the other's change. The write now runs under `flock` beside the file and does nothing unless
 * the file still holds what was read; then the change is worked out again from a new reading.
 *
 * The check is the shell's, on the control machine, so it does not depend on the version of the checkout there.
 */
import { createHash } from "node:crypto";
import { TRIALS_DIR, TRIALS_PATH, parseTrials, readTrialsCommand, writeTrialsCommand, type TrialRecord, type TrialsRead } from "../fleet-trials.ts";

/** Each refused write means another one landed, so this is far more deploys than can end at once. */
export const WRITE_ATTEMPTS = 10;

/** What the guarded write prints instead of writing. */
const CHANGED = "changed";

export class TrialsKeptChanging extends Error {
  constructor() {
    super(`${TRIALS_PATH} changed under this command ${WRITE_ATTEMPTS} times in a row, so nothing of this change was written`);
  }
}

/** `writeTrialsCommand`, only if the file is still `read` (empty for no file). */
export function writeTrialsIfUnchangedCommand(read: string, records: TrialRecord[]): string {
  const sum = createHash("sha256").update(read, "utf8").digest("hex");
  // `writeTrialsCommand` holds no single quote: its content travels as base64.
  return `mkdir -p ${TRIALS_DIR} && flock ${TRIALS_PATH}.lock sh -c 'if [ "$(cat ${TRIALS_PATH} 2>/dev/null | sha256sum)" = "${sum}  -" ]; `
    + `then ${writeTrialsCommand(records)}; else echo ${CHANGED}; fi'`;
}

type Remote = (command: string, options?: { capture?: boolean; timeoutMs?: number }) => unknown;

/**
 * Read, work out, write. `change` is given the records as they stand and answers the records to write, or null for nothing to write; it is asked again
 * after another writer got in between. Answers the reading the last `change` was given.
 */
export function changeTrials(remote: Remote, change: (records: TrialRecord[]) => TrialRecord[] | null, { timeoutMs }: { timeoutMs?: number } = {}): TrialsRead {
  const options = { capture: true, ...(timeoutMs === undefined ? {} : { timeoutMs }) };
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
    const text = String(remote(readTrialsCommand(), options));
    const read = parseTrials(text);
    if ("unreadable" in read) return read;
    const next = change(read.records);
    if (next === null) return read;
    if (String(remote(writeTrialsIfUnchangedCommand(text, next), options) ?? "").trim() !== CHANGED) return read;
  }
  throw new TrialsKeptChanging();
}
