# A11-1092, step 1 of 2: who waits for a box, and which trial holder is asked for it

A ticket's wait for a box is registered with `fleet trial wait`. An idle trial box is asked for from its holder, which answers with a job for the box or with `fleet trial keep`. `fleet status` and `fleet:status` say which trial boxes are idle, for how long and who waits. Nothing ends a trial yet (step 2).

Acceptance:

```bash
node --test src/fleet-trial-waits/waits.test.ts scripts/trial-guide.test.ts src/fleet-trials.test.ts src/fleet-box-status/command.test.ts src/fleet-box-status/remote.test.ts src/fleet-leases/ledger.test.ts src/fleet-jobs/idle-boxes.test.ts
```

**What the block shows:** over a real job store, lease ledger, trials file and waits file in temporary folders, with a clock handed in: each rule of who is asked, when a trial may end, what keeps a box from being idle, two tickets waiting at once, and the guide. `src/fleet-status.test.ts` holds the `fleet:status` lines and runs in CI. No box is touched.
