# A11-830: fleet:patch updates one box first, then all the rest together

What the change does: `ansible/patch.yml` takes batches of `[1, '100%']` when every box in the run reads exactly the manifest's Windows build (a new read-only play before the upgrade), and `[1]` otherwise. The
re-freeze no longer carries `any_errors_fatal`, so one box's failed re-freeze cannot cut short another's. Each box must read back on the whole manifest before the next batch starts, and a box that failed or went unreachable stops every later batch.
`roles/worker/tasks/packages.yml` loses a `run_once` that would fail a parallel batch.

No upgrade is run and no box is contacted: every behaviour test uses local connections and invented readings. It needs `ansible-playbook`.

Acceptance:

```bash
node --test src/control-owned/patch-playbook.test.ts src/fleet-patch.test.ts
cd ansible && ansible-playbook -i inventory.example.yml --syntax-check patch.yml && ansible-playbook -i inventory.example.yml --list-hosts patch.yml
```
