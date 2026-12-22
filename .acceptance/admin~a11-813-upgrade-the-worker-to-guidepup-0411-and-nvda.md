The inventory reader names a parked box by its own name, so a deploy is no longer refused while a box is parked (A11-813).

The test fails on main, where the first box is named `a11y_parked`.

Acceptance:
```bash
pnpm install --frozen-lockfile && node --test --test-name-pattern="a parked box keeps its own name" src/worker-fleet-carried.test.ts
```
