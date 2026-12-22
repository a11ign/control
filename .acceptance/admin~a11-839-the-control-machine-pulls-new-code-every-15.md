# A11-839, step 2 of 3: the four units bring `/root/control` to `main` together with its packages

The auto-off, drift, sweep and daily freeze units run `src/checkout-follow/follow.ts` as their `ExecStartPre`, in place of their own `git fetch` and `git merge`. `src/checkout-follow/units.test.ts` runs each shipped line on a real repository: a changed lockfile moves the tree and the packages together, and a failed install moves neither.

The packages are already linked in a review checkout, so nothing here installs.

Acceptance:
```bash
set -euo pipefail
node --test src/checkout-follow/*.test.ts src/control-owned/no-scheduled-install.test.ts src/fleet-auto-off.test.ts src/fleet-drift.test.ts src/fleet-sweep.test.ts
pnpm run typecheck
pnpm test
for play in auto-off-schedule freeze-schedule fleet-sweep-schedule fleet-jobs-follow-schedule fleet-cli-follow-schedule; do
  ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook --syntax-check -i ansible/inventory.example.yml "ansible/$play.yml"
done
# no unit moves /root/control by itself any more; the install server's unit serves another checkout
test "$(grep -l '^ExecStartPre=.*git merge' ansible/files/*.service)" = ansible/files/a11y-bootstrap.service
```
