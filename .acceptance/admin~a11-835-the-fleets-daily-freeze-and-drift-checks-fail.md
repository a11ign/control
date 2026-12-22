A11-835, step 2 of 2 (https://linear.app/a11ign/issue/A11-835/the-fleets-daily-freeze-and-drift-checks-fail-every-time-so-a-real): the daily freeze fires hourly until every working box is frozen that day, wakes a box that is off, leaves a parked one alone, and fails only for a lever that did not hold or, from 20:00 UTC, a box not frozen that day. Each box the freeze missed, and each difference the drift check has failed for, is one entry in `boxAlerts`. Step 1, the drift check, merged as #209.

Acceptance:

```bash
pnpm install --frozen-lockfile
node --test src/fleet-leases/freeze-day.test.ts src/fleet-leases/freeze-daily.test.ts src/control-owned/freeze-play.test.ts src/control-owned/no-scheduled-install.test.ts src/fleet-drift.test.ts src/fleet-box-status/contract.test.ts src/fleet-box-status/remote.test.ts
pnpm run typecheck
```

**What the block shows:** every test passes, and no test needs a box, sends a packet or starts the real `ansible-playbook` on a host. The cases of this change are named `A11-835: ...`; `src/fleet-leases/freeze-day.test.ts` is new. `freeze-play.test.ts` runs the real `freeze.yml` verdict against a local connection, and skips without `ansible-playbook`. `contract.test.ts` holds a copy of the board's reader.

**After merge, on the control plane, in `/root/control`.** No person has to act. Both parts are agents' runs, in this order:

1. **Install: the worker run of the follow-up ticket** this pull request's worker asked the board for (`writer-request.json`, "Install and read back the hourly daily-freeze units"). The standing approval for running fleet plays from the control plane covers it. It runs `pnpm run fleet:freeze-schedule`, then `systemctl cat a11y-fleet-freeze-daily.timer a11y-fleet-freeze-daily.service`. Pass: `OnCalendar=*-*-* 04..23:11:00` and `TimeoutStartSec=3h`. Until then the installed timer fires once a day.
2. **The next daily run: the verifier run the board starts for A11-835's After-merge check** (the plan's `Runner: agent`, `Window: 48h`), once step 1 has passed. It starts nothing: the timer fires at :11 of each hour from 04:11 to 23:11 UTC. After the first firing from 20:00 UTC on has ended, it reads the lines below (`Result=exec-condition` means that a running play skipped that firing: it reads the next one):

   ```
   systemctl show a11y-fleet-freeze-daily.service -p ActiveState,Result,ExecMainStatus,ExecMainExitTimestamp
   journalctl -u a11y-fleet-freeze-daily.service --since today --no-pager | grep 'freeze: '
   cat runs/fleet-freeze-day.json
   ```

   Pass: `day` is today, `parked` lists the boxes parked in the inventory, and either `Result=success` with `missed` empty, or `Result=exit-code` with every failing box in `missed` for a reason the ticket lists: not frozen by the end of the day, or a lever that did not hold. Anything else is a fail. It records the result, with that output as evidence, through `POST /api/after-merge/A11-835/<n>`.
