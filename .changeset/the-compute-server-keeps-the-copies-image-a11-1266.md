---
"@a11ign/control": patch
---

The compute server keeps the image its copies run from: `compute-server.yml` builds it with the host's network and pins it, and `foresay-loop` has it brought back before a pass where it is gone, or ends the pass with one line (A11-1266).
