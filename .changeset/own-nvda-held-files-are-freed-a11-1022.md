---
"@a11ign/control": patch
---

`ansible/own-nvda.yml` no longer leaves half an install when another process holds a file of our NVDA or works in its folder (A11-1022). It looks for both before it deletes anything, reboots that box (one box at a time, and not one that has become busy), and fails if one is still held, naming the files and any holder it can see.
