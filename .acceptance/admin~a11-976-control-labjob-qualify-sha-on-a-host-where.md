`lab:job --qualify-sha` asks `atomaut state:path lab-jobs` once, before `pending`. With no absolute path it exits 3 with `REFUSING --qualify-sha=:` and posts and dispatches nothing; with one, the first run and its re-run read their records from that folder (A11-976).

Acceptance:

```bash
node --test src/lab-job-record-dir.test.ts src/lab-job.test.ts src/qualification-pin-skew.test.ts src/qualification-layer-refs.test.ts
```
