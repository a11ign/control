The gate method in `docs/worker-agreement/README.md` now says that a page the release fails fast on a JavaScript dialog (screenreader-worker #152) is excluded on both sides, is not a missing capture, and names the two current dev-set pages (18129 recalls page: alert; 18143: confirm). Doc only: `worker-release-gate.ts` and its test are unchanged, `MIN_PAGES` stays 61.

Acceptance:

```bash
bash -c 'set -euo pipefail; grep -q "excluded on both sides" docs/worker-agreement/README.md'
bash -c 'set -euo pipefail; grep -q "18129/safety/recalls-market-withdrawals-safety-alerts" docs/worker-agreement/README.md && grep -q "18143" docs/worker-agreement/README.md'
bash -c 'set -euo pipefail; git diff origin/main --name-only | grep -qv "worker-release-gate"'
```
