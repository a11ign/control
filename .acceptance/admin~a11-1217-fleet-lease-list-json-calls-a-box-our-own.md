`fleet lease list --json` and the trial waits no longer call a box `out: unreachable` when the idle power-off switched it off under the sweep, or when it was woken since that sweep.

Acceptance:
```bash
set -e
node --test src/fleet-jobs/lease-boxes.test.ts src/fleet-jobs/idle-boxes-entry.test.ts src/fleet-trial-waits/waits.test.ts src/fleet-trial-waits/end.test.ts src/fleet-trial-waits/entry.test.ts src/fleet-figures/silence.test.ts src/fleet-asleep/asleep.test.ts src/control-owned/no-scheduled-install.test.ts
pnpm typecheck
npx tsc --noEmit -p tsconfig.json
```
