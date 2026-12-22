---
"@a11ign/control": patch
---

`fleet:status` exits only once its report has gone out (A11-818): over a pipe or ssh, `--json` was cut (65,536 bytes through a Linux pipe, 16,384 through ssh) and did not parse. Exit codes are unchanged.
