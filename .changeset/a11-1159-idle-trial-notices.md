---
"@a11ign/control": patch
---

When a queued job has no box it can use and a trial box stands idle, `fleet job status` names the box and who holds it, `fleet status` shows its idle minutes beside the waiting jobs, and the figure `a11y_fleet_trial_idle_minutes_while_job_waits` is on The boxes dashboard. The box's holder has a notice with the command that puts it back (`fleet trial notices`, and among the answers of `fleet trial wait`). A notice ends nothing (A11-1159).
