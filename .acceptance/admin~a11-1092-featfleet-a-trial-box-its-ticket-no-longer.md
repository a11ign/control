# A11-1092, step 2 of 2: an idle trial box is put back, and the figures say which are idle

A trial box whose holder was told and did not answer in 10 minutes is booked with a `maintain` lease, read again, and put back to production by `fleet:deploy -- --limit=<box>`, one at a time, from a program a user timer on the agents host runs. The fleet figures say how long each trial box is idle and how many tickets wait. No ticket key is in them.

Acceptance:

```bash
node --test src/fleet-trial-waits/end.test.ts src/fleet-trial-waits/end-idle.test.ts src/fleet-trial-waits/entry.test.ts src/fleet-trial-waits/waits.test.ts src/fleet-trial-waits/status.test.ts src/fleet-figures/figures.test.ts src/fleet-figures/files.test.ts src/control-owned/no-scheduled-install.test.ts scripts/trial-guide.test.ts src/fleet-trials.test.ts
```

**What the block shows:** over a real job store, lease ledger, trials file and waits file in temporary folders, with a clock handed in: the booking and the second reading, each way a put-back can end, two tickets waiting at once, the program with a stand-in for the control machine and for the deploy, the unit and play, and the figures. No box is touched and no timer is installed.
