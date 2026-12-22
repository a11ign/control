A11-813, step 2 of 5 (https://linear.app/a11ign/issue/A11-813/upgrade-the-worker-to-guidepup-0411-and-nvda-202632-then-move-the). Control can install, try and check an NVDA version. No pin moves.

What the change does: `a11y_nvda` installs the wanted version when it is absent and keeps the other versions; a trial deploy and a trial job take `--trial-nvda`; a read-only play says whether NVDA's relay listens on loopback only.

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
node --test src/nvda-relay-listener.test.ts src/fleet-jobs/trial.test.ts src/fleet-jobs/runner.test.ts src/fleet-playbook.test.ts src/busy-worker-guard.test.ts
pwsh -NoProfile -Command '$c = New-PesterConfiguration; $c.Run.Path = "ansible/collections/ansible_collections/a11y/worker/tests/unit/plugins/modules/a11y_nvda.Tests.ps1"; $c.Run.Exit = $true; Invoke-Pester -Configuration $c'
pnpm typecheck
```

**After merge:** `ansible/fleet-jobs-install.yml` and `ansible/fleet-cli-agents-install.yml`, so the job service and the agents host's `fleet` know `--trial-nvda`. The first live install of an NVDA by the module is step 3's trial.
