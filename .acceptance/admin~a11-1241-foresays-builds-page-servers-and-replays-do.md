# A11-1241: a submit checks the network of a host that serves the pages

Stand-in connections and addresses: no connection to the internet.

Acceptance:

```bash
pnpm exec rstest run --config scripts/rstest/rstest.config.ts src/fleet-jobs/submit-refuses.test.ts
```
