# A11-834: one box that does not wake no longer fails a whole capture job

What the change does: auto-off sees a job from the moment it is submitted, and `sleep.yml` asks the lease queue once more directly before `shutdown.exe`. A silent box is sent a wake packet again about every 20 to 37 s. A box that still does not come up is dropped by name and the job runs on the rest, unless it was submitted with `--every-box`.

No test sends a packet or reaches a box: the wake, the clock, `/health` and `shutdown.exe` are stand-ins. It needs `pnpm install --frozen-lockfile` and `ansible-playbook`, and Node 24 (which reads TypeScript itself).

Acceptance:

```bash
node --test src/fleet-wake.test.ts src/fleet-auto-off.test.ts src/fleet-dispatch.test.ts src/fleet-facts/remote.test.ts src/fleet-jobs/dropped-at-start.test.ts src/fleet-jobs/runner.test.ts src/fleet-leases/sleep-awaited.test.ts
cd ansible && ansible-playbook -i inventory.example.yml --syntax-check sleep.yml
```
