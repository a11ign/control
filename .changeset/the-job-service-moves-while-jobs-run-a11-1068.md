---
"@a11ign/control": minor
---

The job service moves to a new version of control while jobs run (A11-1068, step 2 of 3). `fleet-jobs-install.yml` builds each version in a folder of its own, asks it with `service.ts --check` whether it reads every unfinished job, switches the `/root/fleet-jobs` link and restarts the service, going back if it does not come up. The stopping service keeps every unfinished job's lease while its captures end, and the new one resumes the same jobs. The updater runs every 5 minutes. It waits for no job, except to move a service that does not yet say it drains: the first move happens when no job is queued or running.
