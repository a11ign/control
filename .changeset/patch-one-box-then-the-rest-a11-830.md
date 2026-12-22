---
"@a11ign/control": patch
---

`fleet:patch` upgrades one box first, then the rest together when every box is on the manifest's Windows build, otherwise one at a time. The first box must read back on the whole manifest before the rest start (A11-830).
