A11-658 (https://linear.app/a11ign/issue/A11-658/control-the-daily-freeze-unit-files-header-still-says-the-run-re). The daily freeze unit's header comment and `Description=` now say the run re-applies the freeze and then the Copilot eviction. No program line of the unit changes.

Acceptance:

```bash
set -e
f=ansible/files/a11y-fleet-freeze-daily.service
# only comment lines and the Description= line differ
bad=$(git diff origin/main -- $f | grep -E '^[-+]' | grep -vE '^(---|\+\+\+)' | grep -vE '^[-+](#|Description=)' || true)
test -z "$bad"
test "$(grep -c 'ONLY the freeze' $f || true)" = 0
grep -q 'roles/worker/tasks/copilot.yml' $f
pnpm test -- src/control-owned/no-scheduled-install.test.ts src/fleet-playbook.test.ts
```
