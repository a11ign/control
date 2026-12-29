import { fleetConsistency, describeMismatches, describeReportedOnly } from "@a11ign/screenreader-fleet/fleet-consistency";
import { FACTS_STORE_VERSION, isFactsJob } from "./types.ts";
import type { CaptureEntry, JobRequest, JobStateFile } from "./types.ts";
import { passesOfJob, selfAgreementOf } from "./self-agreement.ts";
import type { SelfAgreement } from "./self-agreement.ts";

export type SelfAgreementField = { selfAgreement: SelfAgreement | null; selfAgreementReason?: string };

/** What a job's manifest says of its self-agreement: computed once the job is done, `null` with a reason otherwise. */
export function selfAgreementField({ request, state, readRecord }: { request: JobRequest; state: JobStateFile; readRecord: (file: string) => { status: number; capture: unknown } | null }): SelfAgreementField {
  if (state.state !== "done") return { selfAgreement: null, selfAgreementReason: `the job is ${state.state}, not done` };
  const passes = passesOfJob(request, state.captures, readRecord);
  return typeof passes === "string" ? { selfAgreement: null, selfAgreementReason: passes } : { selfAgreement: selfAgreementOf(passes) };
}

/** What `deploy-pins.json` says the fleet should be, as far as it could be read. A pin that cannot be read is stated, not defaulted. */
export type PinsReading = { pins: unknown } | { unreadable: string };

/** A capture the box was sent and that ended there. A capture that never left the queue has no `startedAt`, whatever its status. */
const endedOnItsBox = ({ status, startedAt }: CaptureEntry): boolean => (status === "done" || status === "failed") && startedAt !== undefined;

/** What a capture's own environment says made it. A field of another type is left out, never guessed at. */
export function stampOf(capture: unknown): Pick<CaptureEntry, "workerCode" | "captureProtocol"> {
  const { workerCode, captureProtocol } = (capture as { environment?: Record<string, unknown> | null } | null)?.environment ?? {};
  return { ...(typeof workerCode === "string" && workerCode ? { workerCode } : {}), ...(typeof captureProtocol === "number" ? { captureProtocol } : {}) };
}

/**
 * ONE LINE PER BOX WHOSE CAPTURES NAME ANOTHER WORKER CODE THAN ITS `/health` DID WHEN THE JOB BEGAN (A11-983): the worker was changed under the job, so the
 * manifest's `boxes[].workerCode` is not what captured. A box whose start reading names no code has nothing to differ from. PURE.
 */
export function stampMismatches({ boxes, readings, captures }: Pick<JobStateFile, "boxes" | "readings" | "captures">): string[] {
  return boxes.flatMap((box) => {
    const began = readings[box]?.code;
    if (typeof began !== "string") return [];
    const others = [...new Set(captures.filter((c) => c.box === box && c.workerCode !== undefined && c.workerCode !== began).map((c) => c.workerCode))];
    return others.length ? [`${box}: captured with worker code ${others.join(" and ")}, but its /health said ${began} when the job began`] : [];
  });
}

/**
 * Whether the boxes that captured agree, and `boxes`: the ones compared, in the job's order. A box that ran nothing made no record, so its versions say nothing
 * of the results; with no capture ended (the manifest written when a job starts), every box is compared. `fleetConsistency` leaves out a box with no reading
 * without saying so, so one that captured unread is a mismatch here. A facts job reads no `/health` by design.
 */
function agreementOf(request: JobRequest, state: JobStateFile) {
  const { boxes, captures, readings } = state;
  const changed = stampMismatches(state);
  const captured = new Set(captures.filter(endedOnItsBox).map((c) => c.box));
  const guests = boxes.filter((name) => captured.size === 0 || captured.has(name)).map((worker) => ({
    worker,
    ...(readings[worker]?.environment ? { environment: readings[worker]!.environment! } : {}),
    ...(readings[worker]?.policy ? { policy: readings[worker]!.policy! } : {}),
  }));
  const unread = isFactsJob(request) ? [] : guests.filter((g) => captured.has(g.worker) && !g.environment).map((g) => g.worker);
  const { consistent, mismatches, reportedOnly, compared } = fleetConsistency(guests);
  return {
    consistent: consistent && unread.length === 0 && changed.length === 0,
    mismatches: [...describeMismatches(mismatches), ...unread.map((name) => `${name}: captured, but its versions were not read when the job began, so they are compared with nothing`), ...changed],
    reportedOnly: describeReportedOnly(reportedOnly),
    compared,
    boxes: guests.filter((g) => g.environment || g.policy).map((g) => g.worker),
  };
}

/** `--all-at-once`'s reason, and a `--same-box-as` job's source with what is not on its box; nothing for a job with neither. */
const pairingFields = ({ allAtOnce, allAtOnceReason, sameBoxAs }: JobRequest, { moved }: JobStateFile) => ({
  ...(allAtOnce ? { allAtOnceReason: allAtOnceReason ?? null } : {}),
  ...(sameBoxAs ? { sameBoxAs, moved: moved ?? [] } : {}),
});

/**
 * `results/manifest.json`: written when the job starts and rewritten when it ends, so a job that dies between has still said what it was
 * going to do. It names each box with what its `/health` reported when the job began, the pinned versions the fleet is held to, whether the
 * boxes that captured agree with each other and each with its own captures (recorded; it does not refuse the job), and each capture. Boxes are named, never addressed.
 */
export function buildManifest({ request, state, pins, selfAgreement = { selfAgreement: null, selfAgreementReason: "not computed until the job is done" } }: { request: JobRequest; state: JobStateFile; pins: PinsReading; selfAgreement?: SelfAgreementField }) {
  const cases = request.cases !== undefined;
  const facts = isFactsJob(request);
  return {
    version: facts ? FACTS_STORE_VERSION : cases ? 2 : 1,
    ...(facts ? { kind: "facts" } : {}),
    job: request.id,
    label: request.label,
    state: state.state,
    reason: state.reason ?? null,
    submittedAt: request.submittedAt,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt ?? null,
    pages: request.pages,
    passes: request.passes,
    body: request.body,
    ...(cases ? { cases: request.cases!.map(({ id, url, group, body, attempt }) => ({ id, url, group: group ?? id, body, attempt: attempt ?? 1 })), recaptureOf: request.recaptureOf ?? null } : {}),
    freeze: request.freeze ? { commit: request.freeze.commit, namedAt: request.freeze.namedAt } : null,
    pins,
    ...(request.trial ? { trial: request.trial } : {}),
    ...(request.eachBox ? { eachBox: true as const } : {}),
    ...pairingFields(request, state),
    ...(state.idle ? { idle: state.idle } : {}),
    boxes: state.boxes.map((name) => {
      const reading = state.readings[name];
      const environment = reading?.environment ?? {};
      return {
        name,
        workerCode: reading?.code ?? null,
        windowsBuild: environment.windowsBuild ?? null,
        edge: environment.browserVersion ?? null,
        nvda: environment.screenReaderVersion ?? null,
        read: reading !== null && reading !== undefined,
        // For a box that joined a running job (A11-1065): its versions are those read then.
        ...(state.joinedAt?.[name] ? { joinedAt: state.joinedAt[name] } : {}),
        // A case job's records are stamped by the client from the whole environment, so it is kept whole, beside the fields above.
        ...(cases ? { environment: reading?.environment ?? null } : {}),
      };
    }),
    dropped: state.dropped,
    agreement: agreementOf(request, state),
    notes: state.notes,
    ...selfAgreement,
    captures: state.captures.map(({ page, pass, file, box, status, startedAt, finishedAt, httpStatus, error, note, bounces, case: caseId, group, attempt, workerCode, captureProtocol }) =>
      ({ page, pass, ...(cases ? { case: caseId ?? null, group: group ?? null, attempt: attempt ?? 1 } : {}),
        file, box, status, startedAt: startedAt ?? null, finishedAt: finishedAt ?? null, httpStatus: httpStatus ?? null, error: error ?? null, note: note ?? null, workerCode: workerCode ?? null, captureProtocol: captureProtocol ?? null, ...(bounces?.length ? { bounces } : {}) })),
  };
}
