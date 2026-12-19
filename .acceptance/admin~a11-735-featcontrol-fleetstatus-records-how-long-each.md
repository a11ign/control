A11-735 (https://linear.app/a11ign/issue/A11-735/featcontrol-fleetstatus-records-how-long-each-box-has-been-unreachable): `fleet:status` records how long each box has been unreachable or ready but off the manifest, and a control-plane sweep wakes the silent boxes.

What the change does: `src/fleet-since.ts` (the record, `advanceSince`, `overdueOf`, `sinceLines`, the reads and the atomic write), `src/fleet-sweep.ts` (the program the timer runs: due check, wake, second reading, record), `fleet:status` carrying `since` in `--json` and printing the overdue lines, `a11y-fleet-sweep.{service,timer}` and `ansible/fleet-sweep-schedule.yml`.

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
node --test --test-concurrency=1 src/fleet-since.test.ts src/fleet-sweep.test.ts src/fleet-status.test.ts src/control-owned/no-scheduled-install.test.ts src/control-unit-drift.test.ts
pnpm run typecheck
# Reads the real fleet over the control plane, wakes nobody and writes nothing. Pass: it lists every silent box with unreachableSince set, exit 0.
node --import tsx src/fleet-sweep.ts --dry-run
```
