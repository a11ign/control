# A11-1160, step 2 of 2: `fleet capture submit` refuses what cannot work before it makes a job

A `--body-json` field the job's worker release does not take, and a page that answers 400 or above or not at all.

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-jobs/submit-refuses.test.ts src/fleet-jobs/trial.test.ts src/fleet-jobs/submit-standing.test.ts
```
