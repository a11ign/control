---
"@a11ign/control": minor
---

A stale or broken checkout of control reaches the board (A11-839, step 3 of 3). `fleet status --json` lists `/root/control`, `/root/fleet-jobs` and the agents host's `fleet` checkout in `boxAlerts` when one is more than 24 h behind `main`, keeps failing to update, or has an updater that stopped. A manifest that cannot be read is now an alert on `/root/control` with exit 0, where it was a refused read with exit 1. A new `copies` field says how each copy stands.
