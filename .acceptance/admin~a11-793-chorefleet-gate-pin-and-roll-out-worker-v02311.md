The deploy pins move forward: `deploy-pins.json` names `@a11ign/screenreader-worker` 0.23.11 (with its tarball integrity) and core `b5e32e5e0d357c6be06b9b059fcdd7928fa67140` (the merge commit of a11ign/a11ign#5798, which resolves 0.23.11); `package.json`, `pnpm-lock.yaml` and `src/control-has-no-dependencies.test.ts` follow, and `src/worker-agreement/0.23.11.json` carries the gate job's report. Basis: gate `fj-20261221T112039Z-0aaef9` (A11-793: 99.52% overall, 99.79% focusOrder, 61 pages compared, 0.19% incomplete, `CORRECTNESS: ok`). The Windows, Edge, NVDA and Node pins do not move. Merging moves no box.

Acceptance:

```bash
bash -c 'set -euo pipefail; node -e "const p=require(\"./deploy-pins.json\"); if(p.layers[\"nvda-worker\"].version!==\"0.23.11\"||p.core.commit!==\"b5e32e5e0d357c6be06b9b059fcdd7928fa67140\"||p.layers[\"screenreader-fleet\"].version!==\"0.11.0\")process.exit(1)"'
bash -c 'set -euo pipefail; test "$(npm view @a11ign/screenreader-worker@0.23.11 dist.integrity)" = "$(node -p "require(\"./deploy-pins.json\").layers[\"nvda-worker\"].integrity")"'
bash -c 'set -euo pipefail; for k in windows edge nvda node; do test "$(git show origin/main:deploy-pins.json | node -p "JSON.stringify(JSON.parse(require(\"fs\").readFileSync(0,\"utf8\")).$k)")" = "$(node -p "JSON.stringify(require(\"./deploy-pins.json\").$k)")"; done'
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile --ignore-scripts'
bash -c 'set -euo pipefail; pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include src/control-has-no-dependencies.test.ts --include src/worker-release-gate.test.ts'
```
