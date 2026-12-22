A11-843. A capture the page itself fails no longer counts toward dropping its box from a fleet job, and no longer resets the count either.

Acceptance:

```bash
pnpm run typecheck
node --import tsx --test scripts/page-fault-codes.test.ts src/fleet-jobs/page-faults.test.ts src/fleet-jobs/runner-page-fault.test.ts src/fleet-jobs/runner.test.ts src/fleet-jobs/runner-busy-box.test.ts
```

Pass: `fail 0`. The first test of `runner-page-fault.test.ts` is the ticket's job (three pages held by a modal, then one more page), and it fails on the base.
