`fleet:deploy` sends a box the core commit only, never the control checkout's branch name (A11-948). The converge task has one move (`checkout --detach`, `branch --force main`, `checkout main`), so a box ends on the core's `main` at the target, and a box whose local `main` holds commits that exist nowhere else is refused. The command runs the three test files, the converge tasks for real against throwaway repositories under `ansible-playbook` and `pwsh`; a skipped case fails it (the verdict line then reads `3 files (N skipped)`).

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include "src/checkout-converge.test.ts" --include "src/deploy-converge-checkout.test.ts" --include "src/fleet-playbook.test.ts" 2>&1 | grep -E "^VERDICT pass: [0-9]+ tests in 3 files -- "'
```
