# A capture job that asks for a number of boxes wakes sleeping ones

When fewer boxes are on than the count asks for, the least loaded sleeping ones are woken to make it up. Enough ready boxes wake no other. A box that does not come up is left alone for 30 minutes and another is tried.

Two things are as they were: a `ready` job still takes only the boxes that are on, and `lab-job.yml`'s own count wakes nothing.

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-jobs/boxes.test.ts src/fleet-dispatch.test.ts
```
