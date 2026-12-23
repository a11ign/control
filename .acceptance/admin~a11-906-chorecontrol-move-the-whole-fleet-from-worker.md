The deploy pins name `@a11ign/screenreader-worker` 0.30.0 (with its tarball integrity) and core `e82f84be21b77583a98d4069d00daa67eee4534d` (the merge commit of a11ign/a11ign#5813). Windows, Edge, NVDA, Node, `screenreader-fleet` and `lab` do not move. The gate report `src/worker-agreement/0.30.0.json` is added, and the worker code these pins give is the one the gate's boxes served. Merging moves no box.

Acceptance:

```bash
bash -c 'set -euo pipefail; node -e "const p=require(\"./deploy-pins.json\"); if(p.layers[\"nvda-worker\"].version!==\"0.30.0\"||p.core.commit!==\"e82f84be21b77583a98d4069d00daa67eee4534d\")process.exit(1)"'
bash -c 'set -euo pipefail; test "$(npm view @a11ign/screenreader-worker@0.30.0 dist.integrity)" = "$(node -p "require(\"./deploy-pins.json\").layers[\"nvda-worker\"].integrity")"'
bash -c 'set -euo pipefail; for k in windows edge nvda node lab "layers[\"screenreader-fleet\"]"; do s="const j=(p)=>JSON.stringify(p.$k); const o=require(\"child_process\").execSync(\"git show origin/main:deploy-pins.json\"); if(j(JSON.parse(o))!==j(require(\"./deploy-pins.json\")))process.exit(1)"; node -e "$s"; done'
bash -c 'set -euo pipefail; gh api -H "Accept: application/vnd.github.raw" "repos/a11ign/a11ign/contents/pnpm-lock.yaml?ref=$(node -p "require(\"./deploy-pins.json\").core.commit")" | grep "@a11ign/screenreader-worker@0\.30\.0.:" >/dev/null'
bash -c 'set -euo pipefail; test "$(node --input-type=module -e "const {layerCodeVersion}=await import(\"./src/layer-checkouts.ts\"); console.log(await layerCodeVersion(\"nvda-worker\"))")" = 8f13ea1a2968b657'
bash -c 'set -euo pipefail; node --test src/control-has-no-dependencies.test.ts src/worker-release-gate.test.ts src/fleet-jobs/page-faults.test.ts'
```
