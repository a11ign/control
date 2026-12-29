# A11-1114: a waiting job holds up only the boxes it can use

A job for one of any boxes no longer holds the head of the line. Every waiting job for a number of boxes, or `ready`, reserves every box except those it cannot use, and the service keeps that right while the job waits.

Acceptance:

```bash
node --test src/fleet-jobs/any-one-box.test.ts src/fleet-jobs/cannot-use.test.ts src/fleet-leases/grant.test.ts src/fleet-jobs/partial-start.test.ts src/fleet-jobs/idle-boxes.test.ts src/fleet-jobs/each-box.test.ts src/fleet-jobs/pure.test.ts
```

**What the block shows:** over a real store and lease ledger in temp folders, with made-up boxes, trials and drift: the queue of 2026-12-29 starts the two jobs naming idle trial boxes; the job for any one box takes the first box put back, ahead of a younger one; a large all-or-nothing job is not starved by one-box jobs; `status` and `lease list` name only what is in the way. No box is touched.
