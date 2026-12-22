A11-825 (https://linear.app/a11ign/issue/A11-825/fleet-boxes-a11y-worker-2-to-5-have-been-off-the-network-for-days-wake): a box that does not wake can be parked. `ansible/park.yml` writes `a11y_parked: "<date>: <reason>"` on the worker; a parked box leaves `boxAlerts` for a new `parked` list, is not woken unless named, is never taken by `ready` or a count, and a fleet, facts or lab job naming it is refused.

Acceptance:

```bash
pnpm install --frozen-lockfile
node --test src/fleet-parked.test.ts src/fleet-jobs/boxes.test.ts src/fleet-facts/read.test.ts src/fleet-sweep.test.ts src/fleet-box-status/contract.test.ts src/fleet-box-status/remote.test.ts src/fleet-status.test.ts src/lab-job.test.ts
pnpm run typecheck
```

**What the block shows:** every test passes. It needs `ansible-playbook` on PATH for the two `park.yml` cases and the rendered lab-pool case (without it they report as skipped, which is not a pass). `park.yml` is run as shipped against a temporary inventory: what it writes is read back by `parkedByName`, a box that answers is not parked, a silent one is not unparked. The board's reader (copied in `contract.test.ts`) ignores `parked`.

**The live half** (the four items gone) is a read of the control plane with this branch's `src/fleet-box-status/remote.ts`; its output is in the pull request body.
