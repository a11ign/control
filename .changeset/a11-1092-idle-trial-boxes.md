---
"@a11ign/control": patch
---

A ticket that waits for a box can now be registered on the control machine (`fleet trial wait`), and the holder of an idle trial box is named as the one to ask, with the exact command to keep the box (`fleet trial keep`) (A11-1092). `fleet status` and `fleet:status` say on each idle trial box's `TRIAL` line how long it has been idle, who waits and how the question stands, and `fleet trial idle` lists them with 30 days of history. Nothing ends a trial yet: that is the ticket's second step.
