Records one reading on the real fleet in `docs/fleet-jobs.md`, "Deploys side by side" (A11-1097, the check A11-1094 left open): two trial deploys of `a11y-worker-6` and `a11y-worker-7`, started at once, overlapped, and waited 24 s and 25 s from "box given" to "deploy started". Docs only.

The reading itself cannot be taken again by a block: its evidence is the unit names, times and printed lines in the pull request body. The block holds that the record is in the section, with both units and both lines.

Acceptance:

```bash
bash -c 'set -euo pipefail; s=$(sed -n "/^### Deploys side by side/,/^### Our NVDA/p" docs/fleet-jobs.md); for t in 2026-12-28 a11y-fleet-deploy-my7xhvc1-3803128 a11y-fleet-deploy-my7xhvdo-3803126 "23:49:19 UTC" "23:51:03 UTC" "23:49:20 UTC" "23:51:10 UTC" "box given 2026-12-28T23:48:54.562Z, deploy started 2026-12-28T23:49:19.000Z (24 s)" "box given 2026-12-28T23:48:54.683Z, deploy started 2026-12-28T23:49:20.000Z (25 s)" "runs overlapped" "both waits were under 60 s"; do grep -qF -- "$t" <<<"$s"; done'
```
