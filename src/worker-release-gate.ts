/**
 * THE WORKER RELEASE GATE (A11-668): a screenreader-worker release proposed for the fleet's pins (`deploy-pins.json` `layers.nvda-worker`) must come
 * with a report of the fleet's self-agreement on the dev set, attached to the pin's pull request before the chairman is asked to move the pin.
 * PURE: the pin, the reports and the grandfathered versions are handed in.
 */
export const MIN_PAGES = 61;
export const MIN_OVERALL = 0.995;
export const MIN_FOCUS_ORDER = 0.98;
/** The most units that may be left out of the figure as incomplete (a sweep that hit its deadline), as a share of all units. */
export const MAX_INCOMPLETE = 0.02;

/** `src/worker-agreement/grandfathered.json`: the versions pinned before the gate existed, each with the ticket that let it through. Kept out of the code, which must not copy a pinned version. */
export type Grandfathered = Record<string, string>;

type RateLike = { rate?: number | null };
export type AgreementReport = {
  workerVersion?: string;
  job?: string;
  status?: { state?: string; selfAgreement?: { pagesCompared?: number; overall?: RateLike; channels?: { focusOrder?: RateLike }; incomplete?: { share?: number | null } } | null };
};

const pct = (rate: number): string => `${(rate * 100).toFixed(2)}%`;

type Agreement = NonNullable<NonNullable<AgreementReport["status"]>["selfAgreement"]>;

/** Each condition on a report, in the order they are named: a refusal sentence (after the file's name), or null when it holds. */
const CONDITIONS: ((report: AgreementReport, version: string) => string | null)[] = [
  (r, version) => r.workerVersion === version ? null : `is for worker ${JSON.stringify(r.workerVersion)}, not the pinned ${version}`,
  (r) => r.status?.state === "done" ? null : `job ${r.job ?? "(none)"} is ${JSON.stringify(r.status?.state ?? "unknown")}, not done`,
  (r) => (r.status?.selfAgreement?.pagesCompared ?? 0) >= MIN_PAGES ? null : `${r.status?.selfAgreement?.pagesCompared ?? 0} pages compared, at least ${MIN_PAGES} are required`,
  (r) => below("overall self-agreement", r.status?.selfAgreement?.overall?.rate, MIN_OVERALL),
  (r) => below("focusOrder self-agreement", (r.status?.selfAgreement as Agreement | undefined)?.channels?.focusOrder?.rate, MIN_FOCUS_ORDER),
  (r) => over("incomplete share", r.status?.selfAgreement?.incomplete, MAX_INCOMPLETE),
];

/** A report with no `incomplete` was written before the share existed: refused, so a gate cannot pass on a missing figure. `share: null` means no units at all, read as 0. */
const over = (what: string, incomplete: { share?: number | null } | undefined, ceiling: number): string | null => {
  const share = incomplete?.share;
  if (share === null) return null;
  if (typeof share !== "number") return `${what} unreadable`;
  return share > ceiling ? `${what} ${pct(share)} of units is over ${pct(ceiling)}` : null;
};

const below = (what: string, rate: number | null | undefined, floor: number): string | null =>
  typeof rate === "number" && rate >= floor ? null : `${what} ${typeof rate === "number" ? pct(rate) : "unreadable"} is below ${pct(floor)}`;

/** The first condition the pin fails, or null when it may move. */
export function gateRefusal({ version, report, grandfathered = {} }: { version: string; report: AgreementReport | null; grandfathered?: Grandfathered }): string | null {
  if (Object.hasOwn(grandfathered, version)) return null;
  const where = `src/worker-agreement/${version}.json`;
  if (!report) return `nvda-worker ${version} has no self-agreement report: write ${where} (see docs/worker-agreement/README.md)`;
  const failed = CONDITIONS.map((condition) => condition(report, version)).find((reason) => reason !== null);
  return failed ? `${where}: ${failed}` : null;
}
