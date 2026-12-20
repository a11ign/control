---
"@a11ign/control": patch
---

`fleet job status` of a done job no longer fails with "the service's answer was not JSON" (A11-766). `remote.ts`, `fleet-facts/remote.ts` and the `fleet` CLI called `process.exit` straight after writing to a pipe, which dropped everything past the first pipe chunk of a long answer (17,143 bytes arrived as 8,192 on the control plane); they now exit through `exitWhenFlushed`. An answer that arrives but does not parse is reported as unreadable, with its size, not as "could not reach". A `fleet capture submit --boxes ready` (or a count) that finds no box it may use, such as while every ready box is on a trial, now queues for up to 2 h (`noBoxWaitMs`) and fails then naming the last reason, instead of failing on arrival. A named job and a `--trial` job still fail at start.
