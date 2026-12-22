# A11-859, step 2 of 3: control stops testing the fleet's bootstrap script

`src/layer-control-lab.test.ts` cut the old layer block out of the pinned screenreader-fleet release's `bootstrap-control-plane.sh` and ran it. Step 1 (a11ign/screenreader-fleet#106, in v0.16.5) replaced that block, so the four tests would fail on the pull request that moves the pin. They are deleted; the script is tested in its own repository (`src/control-plane-bootstrap.test.ts`). Every other test in the file is unchanged and the fleet pin does not move.

Also on the rebuild path: `src/lab-laid-copy.ts`'s refusal told the operator to run `pnpm install` or `scripts/lay-layer.ts`, neither of which lays the lab now, so it names the bootstrap; and `ansible/README.md`'s `cd` commands name control's own checkout.

`layer-control-lab.test.ts` runs only laid into a core checkout, which the `checks` job of CI does. The commands below check the deletion and this repository's own checks.

Acceptance:
```bash
set -euo pipefail
if grep -nE 'bootstrapLayers|LAYER_BLOCK|bootstrap-control-plane\.sh' src/layer-control-lab.test.ts; then exit 1; fi
if grep -nE '^\s*cd \S*packages/control' ansible/README.md; then exit 1; fi
if grep -n 'scripts/lay-layer' src/lab-laid-copy.ts; then exit 1; fi
node --test src/lab-laid-copy.test.ts
pnpm run typecheck
pnpm test
```
