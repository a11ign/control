---
"@a11ign/control": patch
---

A `fleet:deploy` without `--trial` now re-takes the fleet drift record for the boxes it read back, so a record taken during a trial no longer makes the job service refuse them until the next hourly check (A11-951).
