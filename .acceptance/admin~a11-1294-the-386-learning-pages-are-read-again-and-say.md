The compute server's gate takes `submit <name> <commit> --full <why> [--also <set>]` and hands the set to `foresay-loop` after the reason (A11-1294, step 1 of 2). It refuses `--also` beside `--only`, without a set, twice and with a set that is no name, and starts nothing.

Acceptance:
```bash
pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include src/compute-server-gate.test.ts
```
