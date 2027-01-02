Every job has a time limit. In `ci.yml`, the one workflow with a `gate`, a red job ends the rest of its run. `workflow-check` holds both. `@a11ign/toolchain` becomes `@hey-proxie/toolchain` (HEY-680).

`.github/workflows/dependabot-auto.yml` and `.github/dependabot.yml` are written by the toolchain, not by hand. What their shell does for cancelled runs, `end-` jobs and real failures is run by the toolchain's own tests (`src/dependabot-auto.test.ts` at v0.25.1, among them "a run ended at its first failure is commented with the job that failed" and "the job that only ended the run is not quoted"). Here `scripts/dependabot-config.test.ts` fails when either file differs from what the pinned toolchain writes, so the filter cannot be removed or turned round in this repository alone: with `select(ender | not)` turned to `select(ender)` that test fails (1 of 3), and passes again when it is put back.

Acceptance:

```bash
pnpm exec workflow-check
pnpm test
```
