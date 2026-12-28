---
"@a11ign/control": patch
---

Grafana's **The boxes** shows how far behind `main` each copy of control is, and why (A11-1068, step 3 of 3): `a11y_fleet_copy_behind_minutes{copy}` and `a11y_fleet_copy_waits{copy,reason}`, one tile per copy, red after 30 minutes. `/root/control`'s follow now fetches `main` while a play runs, so its minutes stay true; its tree still waits for the play. The updaters' state files gain `waiting` and `moving`.
