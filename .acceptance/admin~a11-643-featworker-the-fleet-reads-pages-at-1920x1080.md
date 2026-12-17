A11-643 (https://linear.app/a11ign/issue/A11-643/featworker-the-fleet-reads-pages-at-1920x1080-the-most-common-desktop), step 2 of 3: control pins the screen at 1920x1080 and 100% scaling, and deploys the worker release with the 1920x1080 maximised window.

Acceptance:

```bash
pnpm install --frozen-lockfile
# the pins: the release, and a core whose lockfile resolves it
grep -qF '"version": "0.15.0",' deploy-pins.json
grep -qF '"commit": "1699241ae399f1606598a8f4d2e5fb6d04bfce17"' deploy-pins.json
# These need ansible-playbook and pwsh: without them the behaviour tests are skipped, which is not a pass.
ansible-playbook --version >/dev/null
pwsh -v >/dev/null
node --test src/control-owned/display-mode.test.ts src/control-owned/display-scale.test.ts src/control-owned/provision-stamp-inputs.test.ts src/control-owned/patch-playbook.test.ts src/control-has-no-dependencies.test.ts
pnpm run typecheck
pnpm run layout-check
bash -c 'cd ansible && ANSIBLE_CONFIG=ansible.cfg ansible-playbook --syntax-check -i inventory.example.yml provision-role.yml patch.yml'
bash -c 'cd ansible && python3 check-modules.py'
```

**What the block shows:** the mode and the scaling are pinned from `defaults/main.yml`; a box that does not read the pinned DPI restarts once and then fails; the logon task is registered by the file `patch.yml` runs; the files the stamp hashes are laid before it is stamped.

**What it does not show:** that any box holds 1920x1080 or reads 96 DPI, that `provisionRevision` moves on a box, or that the core lockfile at the pinned commit resolves the release (`layer-pins-core-lock.test.ts`, run by the `checks` job). The first two are the rollout, a later step.
