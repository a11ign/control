---
"@a11ign/control": patch
---

`fleet lease list --json` no longer calls a box `out: unreachable` when the idle power-off switched it off under the sweep, or when it was woken since that sweep, and the trial waits count it the same way (A11-1217).
