A worker can get one page's recording of a finished pass from the compute server (`foresay-server recording <pass> <page> [<browser version>] [--large]`), and `foresay-server` with its installation is in this repository.

Acceptance:
```bash
pnpm exec rstest run --config scripts/rstest/rstest.config.ts src/compute-server-recording.test.ts src/foresay-server.test.ts src/compute-server-gate.test.ts
```
