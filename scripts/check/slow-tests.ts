/**
 * Package test files that take over 60 s alone, with the seconds measured. `pnpm run check --changed` names one the change only reaches, and does not run
 * it; a changed one runs whatever it takes. Filled from the timings of a whole run.
 */
export const SLOW_TESTS: Readonly<Record<string, number>> = {
  "src/own-nvda-play.test.ts": 700,
};
