The compute server takes a pass's copies by what the pass is for, and `foresay-server status` says for each pass under way its order, its copies that run and wait, and when it should end (A11-1295, step 1 of 2). The tests run the gate, the copy's command, the loop and the `foresay-server` script over a temporary home with stand-ins for `k3s`, `systemd-run`, `systemctl` and `ssh`: nothing reaches a server.

Acceptance:

```bash
pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include src/compute-server-turns.test.ts --include src/compute-server.test.ts --include src/compute-server-loop.test.ts --include src/foresay-server.test.ts --include src/compute-server-figures.test.ts --include src/compute-server-gate.test.ts
```
