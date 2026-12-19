The release gate procedure (`docs/worker-agreement/README.md`) now runs screenreader-fleet's `a11ign-gate-report` against the gate job, with the last good gate's job as the baseline, and requires `CORRECTNESS: ok` and `withStructure` of at least 1; `docs/fleet-jobs.md` names it in the "Release gate" bullet. Docs only (step 3 of 3 of A11-711).

Acceptance:

```bash
bash -c 'set -euo pipefail; grep -q "a11ign-gate-report" docs/worker-agreement/README.md'
bash -c 'set -euo pipefail; grep -q "CORRECTNESS: ok" docs/worker-agreement/README.md'
bash -c 'set -euo pipefail; grep -q "CORRECTNESS: ok" docs/fleet-jobs.md'
```
