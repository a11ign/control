A11-951 (https://linear.app/a11ign/issue/A11-951/control-after-a-trial-put-back-fleet-jobs-are-refused-as-off-the). A `fleet:deploy` without `--trial` now re-takes `runs/fleet-drift.json` for the boxes it read back: after the trial records are written it starts `a11y-fleet-drift.service` on the control plane and prints what the new record holds for them. A record taken during the trial no longer keeps the job service refusing those boxes.

Acceptance:

```bash
node --test src/fleet-drift-refresh.test.ts src/fleet-patch.test.ts src/fleet-drift.test.ts
node --test src/fleet-play-unit.test.ts
```

The second command reaches `finishRun`, so a job with no token may refuse it; CI's `checks` job runs it. **What the block shows:** the incident replayed (the unit is started after the trial write, and the new record no longer refuses box 14, where the old one did); a box with no trial record triggers it too; a trial deploy, another playbook, an interrupted run and a deploy that read no box back start nothing; a failed deploy keeps Ansible's status; a stale record causes exactly one more start; a failing unit still counts by its record; an ssh failure, a timeout and a record that is not JSON say `NOT re-taken` without changing the exit; a box that still differs, was not read, or was compared with no manifest is never called on the manifest; an unreadable trial file still exits 1, after the re-take; `fleet:patch` re-takes the record once `patch.yml` has run.
