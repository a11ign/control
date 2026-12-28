/**
 * Package test files that take over 35 s in CI, with the seconds. `pnpm run check --changed` names one the change only reaches, and does not run it; a
 * changed one runs whatever it takes. CI shares the files out over its shards by these seconds (`shard.ts`), and a file not named here weighs 2 s.
 *
 * The sum of each file's test times in CI run 52231006010 (2026-12-28, one job, three rstest workers). The four files of `own-nvda-play/` are estimates
 * from that run's time for each test, less the waits their copy of the play no longer has, until a sharded run has timed them.
 */
export const SLOW_TESTS: Readonly<Record<string, number>> = {
  "src/checkout-follow/fleet-jobs-install-play.test.ts": 555,
  "src/own-nvda-play/held.test.ts": 185,
  "src/fleet-cli-agents-install-play.test.ts": 181,
  "src/own-nvda-play/install.test.ts": 130,
  "src/own-nvda-play/boxes.test.ts": 130,
  "src/layer-control-lab.test.ts": 124,
  "src/control-owned/patch-playbook.test.ts": 118,
  "src/own-nvda-play/removal.test.ts": 105,
  "src/fleet-jobs/service.test.ts": 97,
  "src/display-power-play.test.ts": 68,
  "src/control-owned/freeze-play.test.ts": 59,
  "src/fleet-jobs/move-version.test.ts": 59,
  "src/lab-job.test.ts": 56,
  "src/remove-upload-services.test.ts": 48,
  "src/fleet-parked.test.ts": 36,
};
