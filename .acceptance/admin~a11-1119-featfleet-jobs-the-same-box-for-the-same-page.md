# A11-1119: `--same-box-as`, and `--all-at-once` with its reason

Step 1 of 2. `fleet capture submit --same-box-as <job>` reads each page and pass on the box that read it in that job, and each box starts as soon as it is free and has done its share of that job. `--all-at-once` takes its reason as text and is refused without one.

Acceptance:

```bash
node --test src/fleet-jobs/same-box.test.ts src/fleet-jobs/same-box-job.test.ts src/fleet-jobs/submit-standing.test.ts src/fleet-jobs/idle-boxes.test.ts src/fleet-jobs/store-versions.test.ts src/fleet-leases/eta.test.ts
```

**What the block shows:** `same-box-job.test.ts` runs the service over a real store and lease ledger in temp folders with a made-up fleet: two jobs over 3 boxes with one slow page leave no box idle while it has a page left, each page and pass has the same box in both, and a box that is lost hands its pages to another, said in the status and the manifest. `same-box.test.ts` is the rule alone. `submit-standing.test.ts` and `idle-boxes.test.ts` hold the refusals and the usage lines. No box is touched.
