# A11-857: a job's `agreement` compares the boxes that captured

What the change does: a capture job's `manifest.json` `agreement` compares only the boxes a capture was sent to and ended on (`done` or `failed`), and names them in `agreement.boxes`. An idle box on other versions no longer makes the job inconsistent, so `collect` can write its records. The top-level `boxes` list still names every box.

No test reaches a box. It needs Node 24 (which reads TypeScript itself).

Acceptance:

```bash
node --test src/fleet-jobs/manifest-agreement.test.ts src/fleet-jobs/pure.test.ts
```
