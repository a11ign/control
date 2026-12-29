# A11-1108: a box our own idle power-off switched off is asleep, not broken

The power-off's state and the wake-proof ledger say which silent boxes we switched off ourselves. `fleet:status`, `fleet status` and the Grafana box state call such a box `asleep`; it holds no fleet write and nothing sends anyone to a cable, its power or the chairman. A write play that would reach it is refused with the `fleet:wake` command.

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-asleep/asleep.test.ts src/fleet-deploy-runs/checkout-step.test.ts src/control-owned/no-scheduled-install.test.ts src/fleet-trial-waits/end-idle.test.ts src/fleet-status.test.ts src/fleet-box-status/remote.test.ts src/fleet-box-status/command.test.ts src/fleet-figures/figures.test.ts src/fleet-figures/files.test.ts src/fleet-playbook.test.ts
```

**What the block shows:** each test writes the two files into a temporary checkout and runs the real readers on them: a stamped and proven box is asleep on every surface; a failed wake, no stamp, a later proof, an unreadable file and a parked box keep today's words; the write gate refuses or lets through by `--limit`. No box is touched.
