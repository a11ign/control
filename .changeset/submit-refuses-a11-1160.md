---
"@a11ign/control": minor
---

`fleet capture submit` refuses what cannot work before it makes a job (A11-1160): a `--body-json` field that the job's worker release does not take, named with the version, and a page that answers 400 or above or does not answer within 5 s, named with its status. `--allow-unreachable` submits such a page anyway. A worker release that gives no list of its fields is said to be unknown, and the job goes on.
