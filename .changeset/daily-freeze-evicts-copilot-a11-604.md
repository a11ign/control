---
"@a11ign/control": patch
---

The daily freeze (`ansible/freeze.yml`) now runs the role's Copilot eviction after the freeze, so a box that was off when A11-592 was provisioned loses the apps the first day it is awake (A11-604). An app it removed is recorded in `putBack` as `Copilot app removed: …`, and a box whose eviction did not hold is in `failed`. A box that fails the freeze or the eviction now stays in the play, so the record is written even when every box fails: `ignore_errors` on the old `include_role` never reached the tasks it included.
