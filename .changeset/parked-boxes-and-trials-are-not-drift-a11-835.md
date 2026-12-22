---
"@a11ign/control": patch
---

The hourly drift check fails only for drift (A11-835). It does not ask a parked box, and names it. A box on a trial somebody owns is reported as on trial, for the worker code and the NVDA that trial put there and for at most 48 h, and `fleet status` raises nothing for it. The unit fails once a difference is 2 h old; `fleet:drift` by hand still fails at once. `fleet status --json` gains `trials` and `trialsUnread`, and a trial record gains `nvda`.
