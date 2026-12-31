# Provisioning reads the wake-proof ledger from control's own checkout, and says so when it cannot

The worker role read the ledger through a path only the core's repository had, so every box was reported `UNPROVEN` and nothing failed. It now reads `runs/fleet-wake-proof.json` in the checkout the play runs from, and a failed read is reported as `proof UNREAD`.

The first test file runs the role's two shipped tasks under the real `ansible-playbook`; where Ansible is absent it skips and says so.

Mutation: nine faults written into the two tasks in `bespoke.yml` each made `provision-read.test.ts` fail (`atomaut break-check`).

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-asleep/provision-read.test.ts src/control-runs-under-tsx.test.ts
```
