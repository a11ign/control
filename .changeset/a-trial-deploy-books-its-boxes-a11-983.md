---
"@a11ign/control": patch
---

A trial deploy leases its boxes and writes their trial records before the play starts, the job service gives a box with a record to no job without `--trial`, and a job's manifest and status say when a box's captures name another worker code than it served as the job began (A11-983).
