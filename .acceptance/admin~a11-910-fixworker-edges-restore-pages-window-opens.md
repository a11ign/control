The fleet job service gives a page refused for a foreign window to another box, once (A11-910, step 2 of 2). `docs/fleet-jobs.md`, "A busy box is not a failed capture", says how.

Acceptance:

```bash
node --test src/fleet-jobs/runner-foreign-window.test.ts scripts/page-fault-codes.test.ts
node --test src/fleet-jobs/runner.test.ts src/fleet-jobs/runner-busy-box.test.ts src/fleet-jobs/runner-page-fault.test.ts
```
