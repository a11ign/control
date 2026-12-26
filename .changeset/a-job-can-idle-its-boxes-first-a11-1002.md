---
"@a11ign/control": patch
---

`fleet capture submit` takes two options (A11-1002). `--idle-before <minutes>` (1 to 60) makes the job hold its boxes and send them nothing for that long before its first capture, and `fleet job status` says until when. `--each-box` captures every page once on each leased box, and a capture never moves to another box. A job with either option is store version 4, so it needs the job service reinstalled (`fleet:jobs-install`).
