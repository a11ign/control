An idle box turned its display off, Edge counted its windows as covered, and a capture by our NVDA failed with `own-nvda-no-document` (A11-993). `a11y_power_timeouts` now sets the display's timeout on AC to never; `roles/worker/tasks/display-awake.yml`, run by provisioning and by the new `fleet:display`, also wakes a display that is already off and reads both back; `fleet facts show` has a `display off after` column. The boxes' proof is in the pull request body.

Needs `ansible-playbook` and `pwsh` on PATH: without them the play and script tests skip.

Acceptance:

```bash
bash -c 'set -euo pipefail; command -v ansible-playbook; command -v pwsh; node --import tsx --test src/display-power-play.test.ts src/fleet-facts/*.test.ts src/fleet-playbook.test.ts'
```
