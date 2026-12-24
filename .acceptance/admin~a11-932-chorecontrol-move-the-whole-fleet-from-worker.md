The deploy pins name `@a11ign/screenreader-worker` 0.30.7 (with its tarball integrity) and core `2a28350620173137039f80cdb2a3bda012704d5a` (the merge commit of a11ign/a11ign#5826). Windows, Edge, NVDA, Node, `screenreader-fleet` and `lab` do not move. The gate report `src/worker-agreement/0.30.7.json` is added, and the worker code these pins give is the one the gate's boxes served. Merging moves no box.

Acceptance:

```bash
bash -c 'set -euo pipefail; node -e "const p=require(\"./deploy-pins.json\"); if(p.layers[\"nvda-worker\"].version!==\"0.30.7\"||p.core.commit!==\"2a28350620173137039f80cdb2a3bda012704d5a\")process.exit(1)"'
bash -c 'set -euo pipefail; test "$(npm view @a11ign/screenreader-worker@0.30.7 dist.integrity)" = "$(node -p "require(\"./deploy-pins.json\").layers[\"nvda-worker\"].integrity")"'
bash -c 'set -euo pipefail; for k in windows edge nvda node lab "layers[\"screenreader-fleet\"]"; do s="const j=(p)=>JSON.stringify(p.$k); const o=require(\"child_process\").execSync(\"git show origin/main:deploy-pins.json\"); if(j(JSON.parse(o))!==j(require(\"./deploy-pins.json\")))process.exit(1)"; node -e "$s"; done'
bash -c 'set -euo pipefail; gh api -H "Accept: application/vnd.github.raw" "repos/a11ign/a11ign/contents/pnpm-lock.yaml?ref=$(node -p "require(\"./deploy-pins.json\").core.commit")" | grep -F "@a11ign/screenreader-worker@0.30.7'\'':" >/dev/null'
bash -c 'set -euo pipefail; test "$(node --input-type=module -e "const {layerCodeVersion}=await import(\"./src/layer-checkouts.ts\"); console.log(await layerCodeVersion(\"nvda-worker\"))")" = e0750baae1d7c498'
bash -c 'set -euo pipefail; node -e "if(require(\"./src/worker-agreement/0.30.7.json\").status.trial.code!==\"e0750baae1d7c498\")process.exit(1)"'
bash -c 'set -euo pipefail; node --test src/control-has-no-dependencies.test.ts src/worker-release-gate.test.ts'
```
