The deploy pins move forward: `deploy-pins.json` names `@a11ign/screenreader-worker` 0.23.8 (with its tarball integrity) and core `190b66eac6d8ac65abaf593ad4ef6f8fa1c6c8f7` (the merge commit of a11ign/a11ign#5793, from 0.22.13 and `c08b67e5c`); `package.json`, `pnpm-lock.yaml` and `src/control-has-no-dependencies.test.ts` follow, and `src/worker-agreement/0.23.8.json` carries the gate job's report. Basis: gate `fj-20261220T201008Z-362e5a` (A11-769: 99.7% overall, 99.9% focusOrder, 63 pages). The Windows, Edge, NVDA and Node pins do not move. Merging moves no box.

Acceptance:

```bash
bash -c 'set -euo pipefail; node -e "const p=require(\"./deploy-pins.json\"); if(p.layers[\"nvda-worker\"].version!==\"0.23.8\"||p.core.commit!==\"190b66eac6d8ac65abaf593ad4ef6f8fa1c6c8f7\"||p.layers[\"screenreader-fleet\"].version!==\"0.11.0\")process.exit(1)"'
bash -c 'set -euo pipefail; test "$(npm view @a11ign/screenreader-worker@0.23.8 dist.integrity)" = "$(node -p "require(\"./deploy-pins.json\").layers[\"nvda-worker\"].integrity")"'
bash -c 'set -euo pipefail; for k in windows edge nvda node; do test "$(git show origin/main:deploy-pins.json | node -p "JSON.stringify(JSON.parse(require(\"fs\").readFileSync(0,\"utf8\")).$k)")" = "$(node -p "JSON.stringify(require(\"./deploy-pins.json\").$k)")"; done'
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile --ignore-scripts'
bash -c 'set -euo pipefail; pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include src/control-has-no-dependencies.test.ts --include src/worker-release-gate.test.ts'
```
