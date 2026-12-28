The job service moves to a new version of control while jobs run (A11-1068, step 2 of 3). `ansible/fleet-jobs-install.yml` builds each commit in `/root/fleet-jobs-versions/versions/<commit>`, asks it with `service.ts --check` whether it reads every unfinished job, renames a link over `/root/fleet-jobs`, restarts the service and goes back if it does not come up. The stopping service keeps every unfinished job's lease while its captures end. `src/checkout-follow/jobs-copy.ts` waits for no job, except to move a service that does not say it drains (the first move), which waits until none is queued or running. See `docs/control-copies.md` and `docs/fleet-jobs.md`, "A restart".

The first block runs the real service as processes over fake workers (about 1 minute). The second runs the real play with `ansible-playbook` over a local connection in temporary folders (about 5 minutes). The third covers the drain's renewals, the stored jobs, the updater and the units.

Acceptance:

```bash
node --test src/fleet-jobs/move-version.test.ts
node --test src/checkout-follow/fleet-jobs-install-play.test.ts
node --test src/fleet-jobs/stop-gate.test.ts src/fleet-jobs/drain.test.ts src/fleet-jobs/store-versions.test.ts src/fleet-jobs/fleet-jobs-unit.test.ts 'src/checkout-follow/[!f]*.test.ts' src/checkout-follow/follow.test.ts src/control-owned/no-scheduled-install.test.ts
```
