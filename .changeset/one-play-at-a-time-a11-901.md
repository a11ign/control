---
"@a11ign/control": patch
---

A second run of a play that is still running is refused (exit 2) instead of stopping the first, and a run whose unit was stopped or replaced, or that ended 0 with no `PLAY RECAP`, exits 7 and is never reported as completed (A11-901).
