# A11-784: `fleet status --json` carries `boxAlerts`

`fleet status [--json]` is a command of the fleet client. It runs `src/fleet-box-status/remote.ts` on the control plane (from `/root/control`), which maps the sweep's since-record, crossed with a live reading, to `boxAlerts` (unreachable 24 h or more, ready but off the manifest 2 h or more, one entry per box). Without `--json` it prints a short table. It exits 0 whenever the record was read and 1, with the reason first on stderr, when it was not. The agents install play reads it back.

Acceptance:
```bash
pnpm install --frozen-lockfile
node --test src/fleet-box-status/*.test.ts src/fleet-cli-agents-install.test.ts src/fleet-jobs/*.test.ts src/fleet-since.test.ts src/fleet-status.test.ts
pnpm run typecheck
pnpm test
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook --syntax-check ansible/fleet-cli-agents-install.yml
```

## Step 2 of 2: install, read back, document

The installed client (from `main`) answers on the agents host, and the command and the sweep timer are documented (docs only, no code in this step):

Who runs it: the A11-784 ticket worker (an agent, on the agents host) ran the first two commands before merge, and the board's verifier run (an agent, on the agents host, started once the change is in a release installed there) re-runs them after merge. No person is needed; the third command runs anywhere in the checkout.

```bash
bash -c 'set -euo pipefail; fleet status --json | python3 -I -c "import json,sys; d=json.load(sys.stdin); assert isinstance(d[\"boxAlerts\"], list)"'
bash -c 'set -euo pipefail; fleet status | tail -1 | grep -q "^swept "'
bash -c 'set -euo pipefail; grep -q "a11y-fleet-sweep.timer" ansible/README.md; grep -q "fleet status --json" docs/fleet-jobs.md'
```
