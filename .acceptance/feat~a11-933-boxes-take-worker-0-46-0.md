# The boxes' pins move to worker 0.46.0 and our NVDA (A11-933)

The deploy pins name `@a11ign/screenreader-worker` 0.46.0 (with its tarball integrity) and core `2e5ed275d7e7ac6f121c574558a93f465d60f44f` (the merge commit of a11ign/a11ign#5848), and `ansible/files/own-nvda.json` names run 52845626691 of a11ign/nvda-speech-stream, the build the gate's boxes read with. Windows, Edge, NVDA's version, Node, `screenreader-fleet` and `lab` do not move. The gate report `src/worker-agreement/0.46.0.json` is added, and the worker code these pins give is the one the gate's boxes served. The fleet's figures count a capture that names no reader as `own`, and one that names `guidepup` as `guidepup`. Merging moves no box.

Acceptance:

```bash
bash -c 'set -euo pipefail; node -e "const p=require(\"./deploy-pins.json\"); if(p.layers[\"nvda-worker\"].version!==\"0.46.0\"||p.core.commit!==\"2e5ed275d7e7ac6f121c574558a93f465d60f44f\")process.exit(1)"'
bash -c 'set -euo pipefail; test "$(npm view @a11ign/screenreader-worker@0.46.0 dist.integrity)" = "$(node -p "require(\"./deploy-pins.json\").layers[\"nvda-worker\"].integrity")"'
bash -c 'set -euo pipefail; node -e "const p=require(\"./ansible/files/own-nvda.json\"); if(p.runId!==52845626691||!p.commit.startsWith(\"ccba0b1c\"))process.exit(1)"'
bash -c 'set -euo pipefail; for k in windows edge nvda node lab "layers[\"screenreader-fleet\"]"; do s="const j=(p)=>JSON.stringify(p.$k); const o=require(\"child_process\").execSync(\"git show origin/main:deploy-pins.json\"); if(j(JSON.parse(o))!==j(require(\"./deploy-pins.json\")))process.exit(1)"; node -e "$s"; done'
bash -c 'set -euo pipefail; test "$(node --input-type=module -e "const {layerCodeVersion}=await import(\"./src/layer-checkouts.ts\"); console.log(await layerCodeVersion(\"nvda-worker\"))")" = ee67af31d3dc3309'
bash -c 'set -euo pipefail; node -e "if(require(\"./src/worker-agreement/0.46.0.json\").status.trial.code!==\"ee67af31d3dc3309\")process.exit(1)"'
node --test src/control-has-no-dependencies.test.ts src/worker-release-gate.test.ts src/fleet-figures/figures.test.ts
```
