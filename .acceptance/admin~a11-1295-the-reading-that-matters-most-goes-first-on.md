The page `docs/compute-order.md` says in which order the compute server takes the copies of Foresay's passes, what `foresay-server status` says of them, and how both were shown with real passes on 2 January 2027 (A11-1295, step 2 of 2). The real submission needs the server and is recorded on the page; the block below runs the tests that hold the order the page states.

Acceptance:

```bash
pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include src/compute-server-turns.test.ts --include src/compute-server.test.ts
grep -q 'foresay-first` (100)' docs/compute-order.md
grep -q 'foresay-last` (-100)' docs/compute-order.md
```
