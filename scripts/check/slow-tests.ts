/**
 * Package test files that take over 35 s in CI, with the seconds. `pnpm run check --changed` names one the change only reaches, and does not run it; a
 * changed one runs whatever it takes. CI shares the files out over its shards by these seconds (`shard.ts`), and a file not named here weighs 2 s.
 *
 * The sum of each file's test times in CI run 52242200451 (2026-12-28, three shards, three rstest workers each). The three `fleet-jobs-install-play*`
 * files are the sums of that run's time for each of their tests.
 */
export const SLOW_TESTS: Readonly<Record<string, number>> = {
  "src/checkout-follow/fleet-jobs-install-play-cut-short.test.ts": 208,
  "src/fleet-cli-agents-install-play.test.ts": 195,
  "src/checkout-follow/fleet-jobs-install-play-failures.test.ts": 184,
  "src/checkout-follow/fleet-jobs-install-play.test.ts": 181,
  "src/own-nvda-play/held.test.ts": 154,
  "src/own-nvda-play/boxes.test.ts": 146,
  "src/own-nvda-play/install.test.ts": 129,
  "src/layer-control-lab.test.ts": 123,
  "src/control-owned/patch-playbook.test.ts": 116,
  "src/fleet-jobs/service.test.ts": 97,
  "src/own-nvda-play/removal.test.ts": 95,
  "src/display-power-play.test.ts": 65,
  "src/remove-upload-services.test.ts": 63,
  "src/fleet-jobs/move-version.test.ts": 61,
  "src/lab-job.test.ts": 58,
  "src/control-owned/freeze-play.test.ts": 54,
  "src/fleet-parked.test.ts": 47,
};
