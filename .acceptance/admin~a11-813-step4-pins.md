The deploy pins name `@a11ign/screenreader-worker` 0.26.0 (with its tarball integrity), core `684de51056d35dc9f649be9519662440c9146206` (the merge commit of a11ign/a11ign#5802) and NVDA 2026.3.2. Windows, Edge, Node, `screenreader-fleet` and `lab` do not move, and the gate report `src/worker-agreement/0.26.0.json` is added. Merging moves no box.

Acceptance:

```bash
bash -c 'set -euo pipefail; node -e "const p=require(\"./deploy-pins.json\"); if(p.layers[\"nvda-worker\"].version!==\"0.26.0\"||p.core.commit!==\"684de51056d35dc9f649be9519662440c9146206\"||p.nvda.version!==\"2026.3.2\")process.exit(1)"'
bash -c 'set -euo pipefail; test "$(npm view @a11ign/screenreader-worker@0.26.0 dist.integrity)" = "$(node -p "require(\"./deploy-pins.json\").layers[\"nvda-worker\"].integrity")"'
bash -c 'set -euo pipefail; for k in windows edge node lab; do test "$(git show origin/main:deploy-pins.json | node -p "JSON.stringify(JSON.parse(require(\"fs\").readFileSync(0,\"utf8\")).$k)")" = "$(node -p "JSON.stringify(require(\"./deploy-pins.json\").$k)")"; done'
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile --ignore-scripts'
bash -c 'set -euo pipefail; test "$(node --input-type=module -e "const {layerCodeVersion}=await import(\"./src/layer-checkouts.ts\"); console.log(await layerCodeVersion(\"nvda-worker\"))")" = 5936b67530156a24'
bash -c 'set -euo pipefail; pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include src/control-has-no-dependencies.test.ts --include src/worker-release-gate.test.ts'
```
