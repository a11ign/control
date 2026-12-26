---
"@a11ign/control": patch
---

An idle box no longer turns its display off, which had the next page hidden and failed a capture by our NVDA with `own-nvda-no-document`. `a11y_power_timeouts` sets `monitor-timeout-ac` (default never), the new `fleet:display` reads or (with `--apply`) sets it and wakes the display, and `fleet facts show` has a `display off after` column (A11-993).
