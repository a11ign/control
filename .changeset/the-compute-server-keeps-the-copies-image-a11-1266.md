---
"@a11ign/control": patch
---

The compute server keeps the image its copies run from: `compute-server.yml` builds it with the host's network, from a checked Containerfile in a folder only root writes, and pins it; `foresay-loop` begins no pass without it. Root runs nothing from foresay's home any more (A11-1266).
