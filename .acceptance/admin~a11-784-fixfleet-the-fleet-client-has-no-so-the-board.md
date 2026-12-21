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
