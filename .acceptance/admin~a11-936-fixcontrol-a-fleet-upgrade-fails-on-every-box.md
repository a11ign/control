# A11-936: a lever Windows puts back before the read-back is frozen again

The role's freeze applies every lever and reads it back up to three times (`ansible/roles/worker/tasks/freeze-attempt.yml`, imported by `freeze.yml`). A lever still
wrong after the third read-back fails the box with the same `freeze did not hold: ...` message. No box is touched: the tests run the real task files on local hosts
with the Windows modules faked.

`ansible-playbook` must be on `PATH`: without it the play tests skip, so the first line fails instead.

Acceptance:
```bash
command -v ansible-playbook
node --test src/control-owned/freeze-play.test.ts
node --test src/control-owned/freeze-levers.test.ts src/control-owned/edge-updater-firewall.test.ts src/control-owned/no-scheduled-install.test.ts src/control-owned/provision-stamp-inputs.test.ts
pnpm run typecheck
pnpm test
```
