---
"@a11ign/control": minor
---

`fleet:own-nvda` puts a trial worker and our NVDA on named boxes with one command and puts them back with one (`--put-back`) (A11-1134). A build is named by its run id (`--own-nvda-run`) and fetched when the control machine does not hold it. Every gate of both plays is asked before a box is changed, and parked boxes outside `--limit` need no `--allow-offline`.
