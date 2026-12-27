# A11-1065: a page job starts on the boxes that are free and takes the others as they come free

A page job that names two or more boxes, or asks for a count of two or more, starts when one is free and takes each other box when it comes free. `--all-at-once` keeps the old rule, and `fleet capture submit` says whether the job runs or waits.

Acceptance:

```bash
node --test src/fleet-jobs/partial-start.test.ts src/fleet-jobs/queue-replay.test.ts src/fleet-jobs/submit-standing.test.ts src/fleet-leases/grant.test.ts src/fleet-leases/ledger.test.ts src/fleet-leases/eta.test.ts
```

**What the block shows:** over a real store and lease ledger in temp folders, with a fake fleet: a ten-box job with one box held starts on nine and takes the tenth; a one-box job behind it gets its turn; the all-at-once options wait; the queue of 2026-12-27 replayed puts the nine idle boxes to work. No box is touched.
