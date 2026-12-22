A11-835, step 1 of 2 (https://linear.app/a11ign/issue/A11-835/the-fleets-daily-freeze-and-drift-checks-fail-every-time-so-a-real): the hourly drift check does not ask a parked box, reports a box on an owned trial as on trial, and fails its unit only for drift that has lasted 2 h, a manifest it cannot read, or a lost record. `fleet status` raises nothing for an owned trial. The daily freeze is step 2.

Acceptance:

```bash
pnpm install --frozen-lockfile
node --test src/fleet-drift.test.ts src/fleet-trials.test.ts src/fleet-trials-here.test.ts src/fleet-status.test.ts src/fleet-sweep.test.ts src/fleet-watch.test.ts src/fleet-playbook.test.ts src/fleet-box-status/command.test.ts src/fleet-box-status/contract.test.ts src/fleet-box-status/remote.test.ts src/control-owned/no-scheduled-install.test.ts
pnpm run typecheck
```

**What the block shows:** every test passes, and no test needs a box. The cases of this change are named `A11-835: ...`; `src/fleet-trials-here.test.ts` is new. `contract.test.ts` holds a copy of the board's reader, which ignores the new `trials` field.

**The live half** is a read of the control plane with this branch's `src/fleet-drift.ts` and `src/fleet-box-status/remote.ts` beside `main`'s, in the pull request body.
