---
"@a11ign/control": patch
---

A deploy or trial of named boxes wakes the ones that are off, through the control plane, and a deploy stopped by SIGTERM or SIGINT gives its lease back. `fleet:wake` takes a leading `--` and, where there is no inventory, runs on the control plane.
