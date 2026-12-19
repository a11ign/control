A trial (`fleet:deploy --trial`) now goes to every ready box (a subset needs `--limit` and prints a warning), requires `--owner=<ticket key>`, and is recorded on the control plane with its owner and start; `fleet:status` names a trial whose owner has had no fleet job for 2 h. `deploy.yml` moves a guest's core checkout through one converge step (`checkout --detach` + `branch --force` + read-back, only to the manifest's pin or a branch tip), so a deploy without `--trial` puts a box that is ahead of or diverged from the manifest's core back on the pin. `reset-checkout.yml` and `deploy-pins.json` are untouched. The top-level `fleet` usage line lists `job diff|agreement`, with a test that runs the CLI as the installed wrapper does (A11-734).

No live deploy is run: the tests use injected probes, a fake job list and an injected `ls-remote`.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile >/dev/null; pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include "src/checkout-converge.test.ts" --include "src/deploy-converge-checkout.test.ts" --include "src/fleet-trials.test.ts" --include "src/fleet-status.test.ts" --include "src/fleet-jobs/trial.test.ts" --include "src/fleet-jobs/runner.test.ts" --include "src/fleet-jobs/cli-lists-agreement.test.ts" --include "src/fleet-playbook.test.ts" 2>&1 | grep -E "^VERDICT pass"'
bash -c 'set -euo pipefail; git fetch -q origin main; git diff --exit-code origin/main -- deploy-pins.json ansible/reset-checkout.yml'
bash -c 'set -euo pipefail; usage=$(node src/fleet-jobs/cli.ts 2>&1 || true); printf "%s" "$usage" | grep -q "job status|diff|wait|cancel|recapture|list|fetch|agreement"'
```
