A box whose `/health` `displayMode` is not the `worker_display_mode` pin (1920x1080, read from `ansible/roles/worker/defaults/main.yml`) is now a `Display` difference in the drift check: `fleet:status`, `fleet:drift`, the hourly record, `fleet-since` and the job runner name it, so the box is out of capture. Step 1 of 3 of A11-762.

Acceptance:

```bash
bash -c 'set -euo pipefail; node --test src/fleet-pins.test.ts src/fleet-status.test.ts src/fleet-since.test.ts src/fleet-drift.test.ts src/fleet-patch.test.ts src/fleet-jobs/*.test.ts'
bash -c 'set -euo pipefail; pnpm run typecheck'
bash -c 'set -euo pipefail; grep -q "\"Display\"" src/fleet-pins.ts'
```
