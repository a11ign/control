# A11-1159: the holder of an idle trial box is told when a queued job waits for a box

A queued job with no box it can use now names, in `fleet job status`, the idle trial boxes it could have and who holds them. `fleet status` shows the waiting jobs beside a box's idle minutes, the figure `a11y_fleet_trial_idle_minutes_while_job_waits` is sent and is on The boxes dashboard, and the holder has a notice (`fleet trial notices`) with the command that puts the boxes back. A notice ends nothing.

Not run here: no box, fleet job or running Grafana was used. The control machine runs merged code only.

Acceptance:

```bash
node --test src/fleet-trial-waits/notices.test.ts src/fleet-jobs/cli-idle-trials.test.ts src/fleet-trial-waits/waits.test.ts src/fleet-trial-waits/status.test.ts src/fleet-figures/figures.test.ts scripts/trial-guide.test.ts src/fleet-trials.test.ts
```

**What the block shows:** over a real job store, lease ledger, trials file and waits file in temporary folders, with a clock handed in: the incident's two boxes, job and command; who gets no notice; told once per idle spell; nothing ended hours later; the words and JSON of `fleet job status`; the `TRIAL` line; the figure and its panel; and the guide.
