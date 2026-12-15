A11-604 (https://linear.app/a11ign/issue/A11-604/control-a11y-worker-2-3-4-5-and-11-are-off-the-network-and-did-not): boxes that were off when the Copilot apps were evicted lose them the first day they are awake.

What the change does: the daily `ansible/freeze.yml` runs the role's `copilot.yml` after the freeze on every box it reaches. An app it removed is a put-back in the run's record, a box whose eviction did not hold is not counted frozen, and a box that fails either step stays in the play so the record is written. `freeze-schedule.yml` no longer fails its read-back after removing the patch window, and clears the removed units' failed state.

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
# The whole freeze play with the Windows modules faked, the eviction's place and failure mode, what the daily run may reach, and the schedule play's read-back.
# These need ansible-playbook: without it the behaviour tests are skipped, which is not a pass.
ansible-playbook --version >/dev/null
node --test src/control-owned/freeze-play.test.ts src/control-owned/copilot-levers.test.ts src/control-owned/no-scheduled-install.test.ts src/control-owned/freeze-schedule.test.ts src/busy-worker-guard.test.ts
pnpm run typecheck
pnpm test
for play in freeze freeze-schedule; do (cd ansible && ANSIBLE_CONFIG=ansible.cfg ansible-playbook --syntax-check -i inventory.example.yml "$play.yml"); done
(cd ansible && python3 check-modules.py)
```

**What the block shows:** a box that comes back with an app is evicted and named; a failed or disconnected eviction, or a disconnected policy write, is `failed` and not `frozen`; the record is written when every box fails; an off box is only `unreachable`; the freeze's own put-backs survive a failed eviction; a patch-window removal that worked passes the read-back and one that did not fails it, and each removed unit's failed state is cleared.

**What it does not show:** what the real cmdlets do on a box. That is the live run, quoted in the pull request body.
