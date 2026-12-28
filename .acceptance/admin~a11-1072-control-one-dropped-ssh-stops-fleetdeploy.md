A deploy's follow asks a dropped read again (`src/ssh-retry.ts`), and `fleet:deploy -- --record-put-back` records a finished put-back from the run's own journal without a redeploy (`src/fleet-put-back.ts`). Nothing here reaches a control plane.

Acceptance:

```bash
node --test src/ssh-retry.test.ts src/fleet-put-back.test.ts src/fleet-play-unit.test.ts src/fleet-playbook.test.ts src/fleet-leases/deploy-lease.test.ts
```
