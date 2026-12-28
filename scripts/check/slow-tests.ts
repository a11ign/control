/**
 * Package test files that take over 60 s, with the seconds measured. `pnpm run check --changed` names one the change only reaches, and does not run it; a
 * changed one runs whatever it takes. From the timings of one whole run on 3 cores (2026-12-28), so each is as long as beside two other files.
 */
export const SLOW_TESTS: Readonly<Record<string, number>> = {
  "src/checkout-follow/fleet-jobs-install-play.test.ts": 939,
  "src/own-nvda-play.test.ts": 866,
  "src/fleet-cli-agents-install-play.test.ts": 277,
  "src/control-owned/patch-playbook.test.ts": 229,
  "src/layer-control-lab.test.ts": 216,
  "src/lab-job.test.ts": 132,
  "src/control-owned/freeze-play.test.ts": 118,
  "src/fleet-jobs/service.test.ts": 105,
  "src/display-power-play.test.ts": 98,
  "src/remove-upload-services.test.ts": 90,
  "src/fleet-parked.test.ts": 75,
  "src/fleet-jobs/move-version.test.ts": 64,
};
