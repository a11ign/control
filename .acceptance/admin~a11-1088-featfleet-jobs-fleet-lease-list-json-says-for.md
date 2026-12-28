# A11-1088: `fleet lease list --json` says for each box whether it is free, leased, on trial or out

The answer has a new field, `boxes`: one row `{ box, out, trial }` for each inventory box. When a record cannot be read, `boxes` is null and `boxesUnread` says why. The fields it already had are unchanged.

Acceptance:

```bash
node --test src/fleet-jobs/lease-boxes.test.ts src/fleet-jobs/idle-boxes-entry.test.ts src/fleet-jobs/booking.test.ts src/fleet-leases/deploy-lease.test.ts src/fleet-figures/figures.test.ts
```

**What the block shows:** over a real job store and lease ledger in temp folders: the row of a free, a leased, a parked, an unreachable, a drifting and a trial box; `boxes` null with its reason for each unreadable record, with `leases` and `queue` unchanged; and the real entry point, with a stand-in `ssh`, reading the sweep record and the inventory once. No box is touched.
