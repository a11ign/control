---
"@a11ign/control": patch
---

The daily freeze fails only for something a person must act on (A11-835). Its timer fires hourly from 04:11 to 23:11 UTC and works on the working boxes not yet frozen that day: it wakes the ones that are off, leaves parked ones alone, and waits 45 minutes for leases. The unit fails at once for a lever that did not hold, and from 20:00 for a box not frozen that day. A lever that was put back and held passes and is counted. The day is in `runs/fleet-freeze-day.json`. `fleet status --json` lists each box the freeze missed, and each difference the drift check has failed for, in `boxAlerts`, with `check` and `reason`. Run `pnpm run fleet:freeze-schedule` to install the changed units.
