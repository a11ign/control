# A11-1121: a page that never answered counts against the page's box only when another box captured it

`page-never-answered` joins `EITHERS_FAULT`. The installed worker (0.30.7) does not have the code yet, so it is listed as ahead of the pin, and the list's own test fails once the installed worker has it.

Acceptance:

```bash
node --test scripts/page-fault-codes.test.ts src/fleet-jobs/page-faults.test.ts src/fleet-jobs/runner-page-fault.test.ts
```

**What the block shows:** the code may be the page's and is not the page's outright; a job's only box stays in after three such faults; three on pages another box had captured take the box out; every other code still equals the installed worker's. No box is touched.
