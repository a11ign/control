# A11-1218: a failed wake is not asleep when the proof ledger cannot be written

The ledger write is tried 3 times, a write that still fails is said in the wake's report, and the sweep records when its own wake failed, which the asleep rule reads.

Acceptance:

```bash
pnpm run check --changed
```

**What the block shows:** a stamped box with a surviving proof and a later failed wake is not asleep in `fleet:status`, the write gate, `fleet status` and the Grafana state, and raises its `box-unreachable` line; a failing ledger write is tried 3 times and the report does not claim the proof was dropped. No box is touched.
