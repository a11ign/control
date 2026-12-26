A11-983 (https://linear.app/a11ign/issue/A11-983/a-fleet-capture-job-takes-boxes-under-another-tickets-trial-deploy-and). A `fleet:deploy --trial` takes a `maintain` lease on its boxes and writes their trial records before the unit starts. The job service keeps a job without `--trial` off a box with a record. A job's manifest and `fleet job status` say when a box's captures name another worker code than its `/health` did at the job's start.

Acceptance:

```bash
node --test src/fleet-leases/deploy-lease.test.ts
node --test src/fleet-jobs/runner-trial-records.test.ts src/fleet-jobs/manifest-agreement.test.ts
```

**What the block shows:** the incident replayed over a real ledger and trial file (a job never gets the booked box); the order lock, lease, records, unit; each way a deploy can fail to start; a leased box left out or refused; a partial trial's dropped box keeping its record; a job without `--trial` kept off a recorded box, and leaving one mid-job; the incident's manifest reading `consistent: false`. No box is touched.
