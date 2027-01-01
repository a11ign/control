/**
 * WHICH FAILED CAPTURES THE PAGE CAUSED (A11-843). The worker answers a page's own failure with the same 500 as a broken box's, and only the box's may
 * take it out of its job. Judged by the answer's `fault` code and `diagnostics` marks, never the wording of `error`.
 */

/**
 * The worker's codes that can be the page's, under their names in `@a11ign/screenreader-worker/capture-faults`. Written here because the service does not
 * import the worker package; `scripts/page-fault-codes.test.ts` holds them to it.
 */
export const PAGE_FAULT = {
  PAGE_JS_DIALOG: "page-js-dialog",
  RENDERER_OVER_LIMIT: "renderer-over-limit",
  ENDED_ON_ERROR_PAGE: "ended-on-error-page",
  STRUCTURE_SWEEPS_SKIPPED: "structure-sweeps-skipped",
} as const;

/**
 * The worker's codes that may be the page's or the box's (A11-1071): the answer alone does not say which. The runner counts one against a box only when
 * another box captured the same page. Also held to the worker's codes by `scripts/page-fault-codes.test.ts`, which lists
 * any that the pinned release does not have yet.
 */
export const EITHERS_FAULT = {
  FOCUS_WALK_DEADLINE: "focus-walk-deadline",
  PAGE_NOT_CALMED: "page-not-calmed",
  BROWSE_MODE_NOT_PROVEN: "browse-mode-not-proven",
  PAGE_TYPED_INTO: "page-typed-into",
  PAGE_NEVER_ANSWERED: "page-never-answered",
  PAGE_NEVER_DREW: "page-never-drew",
  PAGE_NOT_READ: "page-not-read",
} as const;

/**
 * A 5xx the runner hands to another box (A11-910): a window that is not the page's was in front, which another box may not have. Also held to the worker's
 * codes by `scripts/page-fault-codes.test.ts`.
 */
export const HANDED_ON_FAULT = { FOREIGN_WINDOW: "foreign-window" } as const;

/** The page's whatever else the answer says: the same page does it again on a fresh browser. */
const ALWAYS_THE_PAGES: readonly unknown[] = [PAGE_FAULT.PAGE_JS_DIALOG, PAGE_FAULT.ENDED_ON_ERROR_PAGE];

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (typeof value === "object" && value !== null ? (value as Fields) : {});
const marksOf = (diagnostics: unknown): Fields[] => (Array.isArray(diagnostics) ? diagnostics.map(fieldsOf) : []);

/**
 * Whether a modal dialog held headings or links of the page. A broken worker also finds no structure, so without this or the proof below the code stays
 * the box's fault. The last `structureSelfCheck` mark decides: it is the answered attempt's.
 */
function heldByModal(diagnostics: unknown): boolean {
  const { heading, link } = fieldsOf(marksOf(diagnostics).filter((mark) => mark.event === "structureSelfCheck").at(-1)?.behindModal);
  return Number(heading) > 0 || Number(link) > 0;
}

/**
 * Whether NVDA answered every sweep with "none" (A11-1019): at least one `sweep` mark, and each ended `exhausted`, its own "no next heading", both ways. A
 * mute or stuck box, or one not in browse mode, ends a sweep some other way. A sweep that threw leaves no `sweep` mark, only a `structural` mark with an
 * `error`, so that mark fails the proof. Known limit: a box whose browse buffer is truly empty
 * could also say "none" to every sweep. The worker fails the known form of that first, a read-through of only `blank` lines, as `read-only-blank`, which stays the box's fault.
 */
function answeredEverySweep(diagnostics: unknown): boolean {
  const marks = marksOf(diagnostics);
  if (marks.some((mark) => mark.event === "structural" && mark.error !== undefined)) return false;
  const sweeps = marks.filter((mark) => mark.event === "sweep");
  return sweeps.length > 0 && sweeps.every((sweep) => sweep.prevStop === "exhausted" && sweep.nextStop === "exhausted");
}

/**
 * Whether the browser was ended for a process measured over the limit. The worker answers the same code when it cannot read the browser's memory at all,
 * which is the box's fault, and that `browserEnded` mark measures no `mb`.
 */
const measuredOverLimit = (diagnostics: unknown): boolean => marksOf(diagnostics).some((mark) => mark.event === "browserEnded" && typeof mark.mb === "number");

/** Whether the page caused the failure this answer body reports. A body that does not say so is the box's fault. PURE. */
export function causedByPage(body: unknown): boolean {
  const { fault, diagnostics } = fieldsOf(body);
  if (fault === PAGE_FAULT.STRUCTURE_SWEEPS_SKIPPED) return heldByModal(diagnostics) || answeredEverySweep(diagnostics);
  if (fault === PAGE_FAULT.RENDERER_OVER_LIMIT) return measuredOverLimit(diagnostics);
  return ALWAYS_THE_PAGES.includes(fault);
}

/** Whether this answer body reports a fault that may be the page's or the box's. PURE. */
export const mayBeThePages = (body: unknown): boolean => Object.values<unknown>(EITHERS_FAULT).includes(fieldsOf(body).fault);

/** Whether this answer body says a window that is not the page's was in front. PURE. */
export const metForeignWindow = (body: unknown): boolean => fieldsOf(body).fault === HANDED_ON_FAULT.FOREIGN_WINDOW;
