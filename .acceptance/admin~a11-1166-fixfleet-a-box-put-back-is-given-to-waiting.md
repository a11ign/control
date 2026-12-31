# A box put back is given to waiting jobs at once

The drift record is read again by whoever lets a put-back's lease go, so a waiting job gets the box at the service's next tick. A `ready` or all-at-once count job with fewer boxes than passes waits instead of failing. `fleet job status` says why each box is left out when no box is known to come free.

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-put-back-next-tick.test.ts src/fleet-own-nvda.test.ts src/fleet-trial-waits/end-idle.test.ts
node_modules/.bin/tsx --test src/fleet-jobs/ready-short-of-passes.test.ts src/fleet-jobs/cannot-use.test.ts
node_modules/.bin/tsx --test src/fleet-jobs/runner.test.ts src/fleet-jobs/runner-no-ready-box.test.ts src/fleet-jobs/runner-trial-records.test.ts src/fleet-jobs/any-one-box.test.ts
```
