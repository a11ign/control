/**
 * Package test files that take over 35 s in CI, with the seconds. `pnpm run check --changed` names one the change only reaches, and does not run it; a
 * changed one runs whatever it takes. CI shares the files out over its shards by these seconds (`shard.ts`), and a file not named here weighs 2 s.
 *
 * The sum of each file's test times in CI run 52247592240 (2026-12-28, four shards, three rstest workers each).
 */
export const SLOW_TESTS: Readonly<Record<string, number>> = {
  "src/checkout-follow/fleet-jobs-install-play.test.ts": 230,
  "src/own-nvda-play/held.test.ts": 219,
  "src/checkout-follow/fleet-jobs-install-play-failures.test.ts": 203,
  "src/checkout-follow/fleet-jobs-install-play-cut-short.test.ts": 202,
  "src/fleet-cli-agents-install-play.test.ts": 176,
  "src/own-nvda-play/boxes.test.ts": 156,
  "src/layer-control-lab.test.ts": 140,
  "src/own-nvda-play/install.test.ts": 133,
  "src/own-nvda-play/removal.test.ts": 128,
  "src/control-owned/patch-playbook.test.ts": 115,
  "src/fleet-jobs/service.test.ts": 102,
  "src/display-power-play.test.ts": 82,
  "src/lab-job.test.ts": 78,
  "src/remove-upload-services.test.ts": 69,
  "src/fleet-jobs/move-version.test.ts": 60,
  "src/control-owned/freeze-play.test.ts": 55,
  "src/fleet-parked.test.ts": 51,
  "src/fleet-playbook.test.ts": 42,
  "src/control-owned/lab-job-lock-two-rows.test.ts": 41,
};
