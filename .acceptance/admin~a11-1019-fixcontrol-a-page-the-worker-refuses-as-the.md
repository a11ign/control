# A11-1019: a page NVDA answered "none" for in every sweep fails itself, not its box

A `structure-sweeps-skipped` answer whose `sweep` marks all ended `exhausted` both ways is the page's failure: a failed record, not retried, and the box's count of faults is left as it is.

Acceptance:

```bash
node --test src/fleet-jobs/page-faults.test.ts src/fleet-jobs/runner-page-fault.test.ts
```

**What the block shows:** which marks count as the proof and which leave the box at fault, and a job in the shape of the ticket's (two boxes, two passes) that ends `done` with no box dropped. No box is touched.
