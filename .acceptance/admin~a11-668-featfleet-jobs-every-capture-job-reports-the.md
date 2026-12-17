A11-668 (https://linear.app/a11ign/issue/A11-668/featfleet-jobs-every-capture-job-reports-the-fleets-self-agreement-and). Every page job with two or more passes reports the fleet's self-agreement per channel and overall with its causes (`fleet job status`, the manifest); `fleet job diff <id> [--page <url>]` prints the differing items side by side; a worker release proposed for the pins is gated on a report.

What the change does: `src/fleet-jobs/self-agreement.ts` (pure), its wiring in `manifest.ts`, `runner.ts`, `store.ts`, `view.ts`, `remote.ts` and `cli.ts`, `src/worker-release-gate.ts` with its test, `docs/worker-agreement/README.md`, `src/worker-agreement/` and a section of `docs/fleet-jobs.md`.

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
node --test --test-concurrency=1 src/fleet-jobs/self-agreement.test.ts src/fleet-jobs/self-agreement-job.test.ts src/worker-release-gate.test.ts src/fleet-jobs/*.test.ts
pnpm typecheck
```

**What the block shows:** each cause is classified on a pair that shows it and the causes add up to the differing units; a finished two-pass job has `selfAgreement` in its manifest and a one-pass job has null with a reason; `status` prints the overall line, the channels and the top causes; `diff` lists pages and prints one page side by side; the gate refuses a missing report, a wrong version, a job not done, fewer than 61 pages, overall under 99.5% and focusOrder under 98%.
