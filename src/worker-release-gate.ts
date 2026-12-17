/**
 * THE WORKER RELEASE GATE (A11-668): a screenreader-worker release proposed for the fleet's pins (`deploy-pins.json` `layers.nvda-worker`) must come
 * with a report of the fleet's self-agreement on the dev set, attached to the pin's pull request before the chairman is asked to move the pin.
 * PURE: the pin, the reports and the grandfathered versions are handed in.
 */
export const MIN_PAGES = 61;
export const MIN_OVERALL = 0.995;
export const MIN_FOCUS_ORDER = 0.98;

/** Versions pinned before the gate existed, each with the ticket that let it through. They need no report. */
export const GRANDFATHERED: Record<string, string> = { "0.15.0": "A11-668" };

type RateLike = { rate?: number | null };
export type AgreementReport = {
  workerVersion?: string;
  job?: string;
  status?: { state?: string; selfAgreement?: { pagesCompared?: number; overall?: RateLike; channels?: { focusOrder?: RateLike } } | null };
};

const pct = (rate: number): string => `${(rate * 100).toFixed(2)}%`;

/** The first condition the pin fails, or null when it may move. */
export function gateRefusal({ version, report, grandfathered = GRANDFATHERED }: { version: string; report: AgreementReport | null; grandfathered?: Record<string, string> }): string | null {
  if (Object.hasOwn(grandfathered, version)) return null;
  const where = `docs/worker-agreement/${version}.json`;
  if (!report) return `nvda-worker ${version} has no self-agreement report: write ${where} (see docs/worker-agreement/README.md)`;
  if (report.workerVersion !== version) return `${where} is for worker ${JSON.stringify(report.workerVersion)}, not the pinned ${version}`;
  if (report.status?.state !== "done") return `${where}: job ${report.job ?? "(none)"} is ${JSON.stringify(report.status?.state ?? "unknown")}, not done`;
  const agreement = report.status.selfAgreement;
  const pages = agreement?.pagesCompared ?? 0;
  if (pages < MIN_PAGES) return `${where}: ${pages} pages compared, at least ${MIN_PAGES} are required`;
  const overall = agreement?.overall?.rate;
  if (typeof overall !== "number" || overall < MIN_OVERALL) return `${where}: overall self-agreement ${typeof overall === "number" ? pct(overall) : "unreadable"} is below ${pct(MIN_OVERALL)}`;
  const focus = agreement?.channels?.focusOrder?.rate;
  if (typeof focus !== "number" || focus < MIN_FOCUS_ORDER) return `${where}: focusOrder self-agreement ${typeof focus === "number" ? pct(focus) : "unreadable"} is below ${pct(MIN_FOCUS_ORDER)}`;
  return null;
}
