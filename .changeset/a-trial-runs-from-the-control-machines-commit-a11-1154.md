---
"@a11ign/control": patch
---

Putting a trial on a box or taking it off runs from the commit the control machine is on, so a merge into `control` between its two plays no longer leaves a box half put back, and a copy with no changes of its own needs no branch (A11-1154). A put-back that stops names each box, what is still on it and the command that finishes it.
