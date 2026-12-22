# A11-839, step 1 of 3: control's checkouts can follow `main` together with their packages

`src/checkout-follow/follow.ts` installs a new commit's packages in a staging folder, then moves the tree and swaps the packages in; a failed install moves nothing. `jobs-copy.ts` and `cli-copy.ts` run the present plays for the other two checkouts, when they are behind and no fleet job is queued or running. Two timer pairs and the plays that lay them are added and are NOT laid by this step. `fleet-cli-agents-install.yml` names the checkout where it is, `~/.atomaut/fleet-cli`.

Acceptance:
```bash
set -euo pipefail
pnpm install --frozen-lockfile
node --test src/checkout-follow/*.test.ts src/control-owned/no-scheduled-install.test.ts src/fleet-cli-agents-install.test.ts src/fleet-jobs/cli-lists-agreement.test.ts src/fleet-jobs/fleet-jobs-unit.test.ts
pnpm run typecheck
pnpm test
for play in fleet-jobs-follow-schedule fleet-cli-follow-schedule fleet-cli-agents-install; do
  ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook --syntax-check -i ansible/inventory.example.yml "ansible/$play.yml"
done
# the inventory jobs-copy.ts hands the play names one control machine: this one
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-inventory -i src/checkout-follow/this-control-machine.ini --playbook-dir ansible --host a11y-control | grep -q '"ansible_connection": "local"'
```
