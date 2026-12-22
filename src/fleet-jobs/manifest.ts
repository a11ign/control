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

/**
 * The boxes `agreement` compares, in the job's order: those that captured. A box that ran nothing made no record, so its versions say nothing of the results.
 * With no capture ended (the manifest written when a job starts), every box.
 */
function boxesToCompare({ boxes, captures }: JobStateFile): string[] {
  const captured = new Set(captures.filter(endedOnItsBox).map((c) => c.box));
  return captured.size === 0 ? boxes : boxes.filter((name) => captured.has(name));
}

/**
 * `results/manifest.json`: written when the job starts and rewritten when it ends, so a job that dies between has still said what it was
 * going to do. It names each box with what its `/health` reported when the job began, the pinned versions the fleet is held to, whether the
 * boxes that captured agree with each other (recorded; it does not refuse the job), and each capture. Boxes are named, never addressed.
 */
export function buildManifest({ request, state, pins, selfAgreement = { selfAgreement: null, selfAgreementReason: "not computed until the job is done" } }: { request: JobRequest; state: JobStateFile; pins: PinsReading; selfAgreement?: SelfAgreementField }) {
  const compared = boxesToCompare(state);
  const guests = compared.map((worker) => ({
    worker,
    ...(state.readings[worker]?.environment ? { environment: state.readings[worker]!.environment! } : {}),
    ...(state.readings[worker]?.policy ? { policy: state.readings[worker]!.policy! } : {}),
  }));
  const agreement = fleetConsistency(guests);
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
        // A case job's records are stamped by the client from the whole environment, so it is kept whole, beside the fields above.
        ...(cases ? { environment: reading?.environment ?? null } : {}),
      };
    }),
    dropped: state.dropped,
    agreement: { consistent: agreement.consistent, mismatches: describeMismatches(agreement.mismatches), reportedOnly: describeReportedOnly(agreement.reportedOnly), compared: agreement.compared, boxes: compared },
    notes: state.notes,
    ...selfAgreement,
    captures: state.captures.map(({ page, pass, file, box, status, startedAt, finishedAt, httpStatus, error, note, bounces, case: caseId, group, attempt }) =>
      ({ page, pass, ...(cases ? { case: caseId ?? null, group: group ?? null, attempt: attempt ?? 1 } : {}),
        file, box, status, startedAt: startedAt ?? null, finishedAt: finishedAt ?? null, httpStatus: httpStatus ?? null, error: error ?? null, note: note ?? null, ...(bounces?.length ? { bounces } : {}) })),
  };
}
