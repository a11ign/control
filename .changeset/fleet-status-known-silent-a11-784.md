---
"@a11ign/control": patch
---

`fleet status --json` lists a box that was known to be silent before the sweep record began (A11-784). The record's clock starts at a box's first sweep, so boxes 2 to 5, off the network for days, were not listed until 24 h after the timer was installed. `src/fleet-known-silent.ts` holds a dated, sourced time for each (control #167, 2026-12-15); a box counts from the earlier of that and the record's time, only while it is silent in the live reading too, in `fleet:status` and `fleet status` alike.
