A11-835, step 2 of 2 (https://linear.app/a11ign/issue/A11-835/the-fleets-daily-freeze-and-drift-checks-fail-every-time-so-a-real): the daily freeze fires hourly until every working box is frozen that day, wakes a box that is off, leaves a parked one alone, and fails only for a lever that did not hold or, from 20:00 UTC, a box not frozen that day. Each box the freeze missed, and each difference the drift check has failed for, is one entry in `boxAlerts`. Step 1, the drift check, merged as #209.

Acceptance:

```bash
pnpm install --frozen-lockfile
node --test src/fleet-leases/freeze-day.test.ts src/fleet-leases/freeze-daily.test.ts src/control-owned/freeze-play.test.ts src/control-owned/no-scheduled-install.test.ts src/fleet-drift.test.ts src/fleet-box-status/contract.test.ts src/fleet-box-status/remote.test.ts
pnpm run typecheck
```

**What the block shows:** every test passes, and no test needs a box, sends a packet or starts the real `ansible-playbook` on a host. The cases of this change are named `A11-835: ...`; `src/fleet-leases/freeze-day.test.ts` is new. `freeze-play.test.ts` runs the real `freeze.yml` verdict against a local connection, and skips without `ansible-playbook`. `contract.test.ts` holds a copy of the board's reader.

**After merge:** `pnpm run fleet:freeze-schedule` installs the hourly timer and the changed service on the control plane. Until then the installed timer fires once a day.
