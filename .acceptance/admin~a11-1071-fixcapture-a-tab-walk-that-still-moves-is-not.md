A page's fault does not cost a job its box (A11-1071, step 2 of 3). `focus-walk-deadline`, `page-not-calmed`, `browse-mode-not-proven` and `page-typed-into` count against a box only when another box of the job captured the same page. The job service gives one capture 820 s, and its unit's `TimeoutStopSec` is 880.

The block runs the runner's page-fault tests, the codes against the pinned worker's own, and the two checks of the limits.

Acceptance:

```bash
node --import tsx --test src/fleet-jobs/runner-page-fault.test.ts src/fleet-jobs/page-faults.test.ts src/fleet-jobs/fleet-jobs-unit.test.ts scripts/page-fault-codes.test.ts scripts/capture-ceiling.test.ts
```
