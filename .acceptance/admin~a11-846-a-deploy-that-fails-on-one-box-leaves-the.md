A11-846. `fleet:deploy` counts a box as read back only when the log holds what that box served. A box stopped by another box's failure keeps its trial record and is named as `NOT read back`.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include src/deploy-read-back.test.ts --include src/fleet-trials.test.ts --include src/fleet-playbook.test.ts --include src/fleet-jobs/trial-recap.test.ts
```

Pass: `VERDICT pass`. The test that runs the real `Report` task needs `ansible-playbook` and skips by name without it.
