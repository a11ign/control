# A11-839, step 3 of 3: a stale or broken copy of control reaches the board

`fleet status --json` lists each of control's three checkouts in `boxAlerts` when it is stale or broken, and a manifest that cannot be read is an alert on `/root/control` with exit 0. The rules are in `src/checkout-follow/alerts.ts`. `src/fleet-box-status/remote.test.ts` replays the incident: a checkout whose installed worker is not the pinned one gives one `control-machine:/root/control` alert and exit 0. `src/fleet-box-status/contract.test.ts` reads the answer as the board does.

The packages are already linked in a review checkout, so nothing here installs.

Acceptance:
```bash
set -euo pipefail
node --test src/checkout-follow/*.test.ts src/fleet-box-status/*.test.ts src/fleet-cli-agents-install.test.ts
pnpm run typecheck
pnpm test
# the CLI's old path is named nowhere a reader would follow it
! grep -n 'agent-org/fleet-cli' CLAUDE.md
```
