/**
 * A PUT-BACK RE-TAKES THE DRIFT RECORD (A11-951). The job service refuses a box that `runs/fleet-drift.json` lists, and only the hourly
 * `a11y-fleet-drift.service` wrote it, so a record taken during a trial kept refusing boxes that the deploy had since read back on the manifest. After
 * a deploy without `--trial`, this starts that unit once the trial records are handled, and says what the new record holds for the boxes read back.
 *
 * `fleet:patch` asks again after `patch.yml` (`fleet-upgrade.ts`): its deploy step records the boxes before they are upgraded.
 *
 * The record is taken again, never edited: it stays a measurement with one writer. Nothing here changes the deploy's exit status or throws: the boxes
 * are deployed and read back either way, and the hourly check still repairs a record this could not re-take.
 */
import { CONTROL_PLANE_CHECKOUT_PATH } from "./control-plane-checkout.ts";
import { lastRunOf } from "./deploy-read-back.ts";
import { FLEET_DRIFT_PATH, differenceWords, parseDriftRecord, type DriftRecord } from "./fleet-drift.ts";
import { DriftUnreadable, driftFrom } from "./fleet-jobs/drift.ts";
import { recapBoxes } from "./fleet-jobs/trial-recap.ts";
import { deployedAndReadBack } from "./fleet-trials.ts";

const DRIFT_UNIT = "a11y-fleet-drift.service";
const START_COMMAND = `systemctl start ${DRIFT_UNIT}`;

/**
 * The control plane's clock, the start, then the record. `;` and not `&&`: the unit fails when any box in the fleet has old drift, and it has still
 * written the record then, so the record is the verdict and the unit's exit status is not.
 */
const RETAKE_COMMAND = `date -u +%Y-%m-%dT%H:%M:%S.%3NZ; ${START_COMMAND} >&2; cat ${CONTROL_PLANE_CHECKOUT_PATH}/${FLEET_DRIFT_PATH}`;

/** The unit brings the checkout to `main` with its packages before it reads the boxes. */
const ATTEMPT_TIMEOUT_MS = 10 * 60 * 1000;

/** Starting a unit that is already running joins that run, which may have asked a box before the put-back: one more start reads after it. */
const ATTEMPTS = 2;

type Remote = (command: string, options?: { capture?: boolean; timeoutMs?: number }) => unknown;

/** `refused` is what the job service makes of the same text, box by box: it keeps a field this checkout does not know, which `record` drops. */
type Retaken = { record: DriftRecord; refused: Record<string, string> } | { failed: string };

/** The last line the remote command wrote to stderr, never the error's message: that holds the whole ssh command line, the key's path with it. */
function whySshFailed(error: unknown): string {
  const { code, status, stderr } = error as { code?: string; status?: number | null; stderr?: string | Buffer };
  if (code === "ETIMEDOUT") return `it did not end within ${ATTEMPT_TIMEOUT_MS / 60_000} minutes`;
  return String(stderr ?? "").trim().split("\n").at(-1) || `ssh to the control plane failed (${status ?? code ?? "no status"})`;
}

/** A record whose reading began at or after the request: `checkedAt` is taken before the boxes are asked. */
function retake(remote: Remote): Retaken {
  // A11-1094: the age is judged against the FIRST request. A second put-back asking alongside joins one reading after another, and a reading that began
  // after this one first asked has read its boxes since they were put back.
  let firstRequestedAt = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const [requestedAt = "", ...text] = String(remote(RETAKE_COMMAND, { capture: true, timeoutMs: ATTEMPT_TIMEOUT_MS })).split("\n");
    const written = text.join("\n");
    const record = parseDriftRecord(written);
    if (record === null) return { failed: "what the control plane holds is not a drift record" };
    firstRequestedAt ||= requestedAt;
    if (Date.parse(record.checkedAt) >= Date.parse(firstRequestedAt)) return { record, refused: driftFrom(written) };
  }
  return { failed: `the record is still older than the request after ${ATTEMPTS} starts` };
}

/** Why the reading did not compare this box, or null when it did. A parked box is never asked. */
function whyUnread(record: DriftRecord, box: string): string | null {
  if (record.parked.includes(box)) return "parked";
  if (record.asked.length > 0 && !record.asked.includes(box)) return "it is not in the inventory the check reads";
  const holder = record.skipped[box];
  if (holder !== undefined) {
    const carried = record.differences.some((difference) => difference.box === box);
    return carried ? `${holder}; jobs are still refused there on its last reading` : holder;
  }
  return record.unreachable.includes(box) ? "it did not answer" : null;
}

/** What the new record holds for the boxes read back, one line per fact. */
function recordLines({ record, refused }: { record: DriftRecord; refused: Record<string, string> }, boxes: string[]): string[] {
  const retaken = `drift record re-taken at ${record.checkedAt}`;
  if (record.unreadable !== null) return [`${retaken}, but nothing was compared (${record.unreadable}): ${boxes.join(", ")} not shown on the manifest`];
  const unread = boxes.flatMap((box) => {
    const why = whyUnread(record, box);
    return why === null ? [] : [{ box, why }];
  });
  const compared = boxes.filter((box) => !unread.some((entry) => entry.box === box));
  const onManifest = compared.filter((box) => !(box in refused));
  const off = compared.filter((box) => box in refused).flatMap((box) => {
    const known = record.differences.filter((difference) => difference.box === box);
    return known.length ? known.map(differenceWords) : [`${box} ${refused[box]}`];
  });
  return [
    ...(onManifest.length ? [`${retaken}: ${onManifest.join(", ")} on the manifest`] : []),
    ...off.map((words) => `${retaken}: STILL OFF THE MANIFEST, jobs will be refused there: ${words}`),
    ...unread.map(({ box, why }) => `${retaken}: ${box} was NOT read (${why})`),
  ];
}

const notRetaken = (why: string): string => `the drift record was NOT re-taken: ${why}. Jobs may be refused on these boxes until the hourly `
  + `check; to run it now, on the control plane: ${START_COMMAND}`;

/** Re-take the record and say what it holds for `boxes`. No box, no start. */
export function retakeDriftRecordFor(boxes: string[], remote: Remote): void {
  if (boxes.length === 0) return;
  process.stdout.write(`  re-taking the drift record for ${boxes.join(", ")} (each attempt can take up to ${ATTEMPT_TIMEOUT_MS / 60_000} minutes)\n`);
  let taken: Retaken;
  try {
    taken = retake(remote);
  } catch (error) {
    taken = { failed: error instanceof DriftUnreadable ? error.message : whySshFailed(error) };
  }
  if ("failed" in taken) process.stderr.write(`\n  ${notRetaken(taken.failed)}\n`);
  else process.stdout.write(recordLines(taken, boxes).map((line) => `  ${line}\n`).join(""));
}

/** The put-back's re-take: for the boxes `log` shows deployed and read back. */
export function retakeDriftRecord(log: string, remote: Remote): void {
  retakeDriftRecordFor(deployedAndReadBack(recapBoxes(lastRunOf(log)), log), remote);
}
