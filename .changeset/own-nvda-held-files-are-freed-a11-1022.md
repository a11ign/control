---
"@a11ign/control": patch
---

`ansible/own-nvda.yml` no longer leaves half an install when another process holds a file of our NVDA (A11-1022). It looks for held files before it deletes anything, reboots that box (one box at a time, and not one that has become busy), and fails if one is still held, naming the files and any holder it can see.
