---
"@a11ign/control": patch
---

Lab job records go to the folder `atomaut state:path lab-jobs` prints, not `~/.cache/a11ign/lab-jobs` (A11-864). `run-job.yml` writes there and `lab:job --qualify-sha` reads there. When atomaut does not answer with a path, the reason is printed, no record is written or read, and there is no fallback.
