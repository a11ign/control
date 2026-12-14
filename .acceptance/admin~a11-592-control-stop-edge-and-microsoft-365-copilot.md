A11-592 (https://linear.app/a11ign/issue/A11-592/control-stop-edge-and-microsoft-365-copilot-windows-opening-on-the): stop Copilot and Microsoft 365 Copilot windows opening on the fleet workers.

What the change does: `ansible/roles/worker/tasks/copilot.yml` and the new `a11y_copilot` module stop the Copilot apps' processes, remove and deprovision the `Microsoft.Copilot` and `Microsoft.MicrosoftOfficeHub` packages, uninstall the Win32 "Microsoft Copilot" app, and fail unless all of it reads back gone. The role runs it last; `patch.yml` runs it after its installs and reports a failure instead of stopping. CI's `ansible` job now runs the collection's Pester tests.

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
# The names and policy values held as literals, where the role and the upgrade run the eviction, and the stamp's exemptions.
node --test src/control-owned/copilot-levers.test.ts src/control-owned/provision-stamp-inputs.test.ts src/control-owned/patch-playbook.test.ts
# The module itself, run whole against a fake box (needs pwsh and Pester 5.7.1).
pwsh -NoProfile -Command 'Import-Module Pester -RequiredVersion 5.7.1; $c = New-PesterConfiguration; $c.Run.Path = "ansible/collections/ansible_collections/a11y/worker/tests"; $c.Run.Exit = $true; Invoke-Pester -Configuration $c'
pnpm run typecheck
pnpm test
# The playbooks parse and every task's arguments exist.
for play in provision-role patch; do (cd ansible && ANSIBLE_CONFIG=ansible.cfg ansible-playbook --syntax-check -i inventory.example.yml "$play.yml"); done
(cd ansible && python3 check-modules.py)
```

**What the block shows:** a removal that leaves an app, its provisioned package or a process behind fails the module by name; a box with nothing reads `changed: false`; a name or value changed or dropped in `copilot.yml`, a `failed_when` or `when` on the eviction, or an import that is not last, fails a test; `provisionRevision`'s hashed file holds none of the levers.

**What it does not show:** what the real cmdlets and the Win32 uninstaller do on a box. That is the live converge, quoted in the pull request body. The upgrade path (`patch.yml`) is not run live.
