# A11-856, step 2 of 2: control's carried inventory reader leaves a parked box out of the capture set

The `fleet-env` section of `src/worker-fleet-carried.ts` is copied from screenreader-fleet's `main` (v0.16.4). `controlPlaneFleet` asks `parkedByName` before the carried reader, so a refused mark keeps the words it had.

Acceptance:
```bash
set -euo pipefail
pnpm install --frozen-lockfile
node --test src/worker-fleet-carried.test.ts src/fleet-parked.test.ts src/control-plane-fleet*.test.ts
pnpm run typecheck
pnpm test
```
