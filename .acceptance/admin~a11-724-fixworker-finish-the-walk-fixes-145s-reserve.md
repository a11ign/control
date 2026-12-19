The deploy pins move forward: `deploy-pins.json` names `@a11ign/screenreader-worker` 0.22.13 (with its tarball integrity) and core `c08b67e5c82de175d032d8d801816e1e45b33969` (from 0.15.0 and `1699241ae`), and `package.json`, `pnpm-lock.yaml` and `src/control-has-no-dependencies.test.ts` follow. Basis: the full gate `fj-20261219T091022Z-30d01d` on the worker trial (fleet agreement 99.6% overall, 99.5% focus order, bars 99.5 and 98), accepted by the Owner's 11:25 decision on A11-724. Merging moves no box; the whole-fleet `fleet:deploy` does.

Acceptance:

```bash
bash -c 'set -euo pipefail; node -e "const p=require(\"./deploy-pins.json\"); if(p.layers[\"nvda-worker\"].version!==\"0.22.13\"||p.core.commit!==\"c08b67e5c82de175d032d8d801816e1e45b33969\")process.exit(1)"'
bash -c 'set -euo pipefail; test "$(npm view @a11ign/screenreader-worker@0.22.13 dist.integrity)" = "$(node -p "require(\"./deploy-pins.json\").layers[\"nvda-worker\"].integrity")"'
bash -c 'set -euo pipefail; pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include src/control-has-no-dependencies.test.ts --include src/worker-release-gate.test.ts'
```
