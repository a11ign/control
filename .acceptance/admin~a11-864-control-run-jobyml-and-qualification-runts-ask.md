A lab job's record goes to the folder `atomaut state:path lab-jobs` prints, and `--qualify-sha` reads it from there. Neither has a fallback (A11-864).

Acceptance:

```bash
node --test src/lab-job-record-dir.test.ts
pnpm run typecheck
```
