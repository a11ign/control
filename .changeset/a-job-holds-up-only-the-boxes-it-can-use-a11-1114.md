---
"@a11ign/control": patch
---

A waiting job holds up only the boxes it can use (A11-1114). A job for one of any boxes no longer holds the head of the line, each waiting job's place says which boxes it cannot use and is kept right while it waits, and `fleet job status` names as "waiting on" only what is in the way of the job's boxes.
