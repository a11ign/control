A11-827 (https://linear.app/a11ign/issue/A11-827/the-fleet-install-server-on-8099-is-a-2026-08-16-copy-that-does-not). The install server on the control plane's port 8099 is laid by a control play, follows screenreader-fleet's `main`, and the hourly watch reports a served file that is not `main`'s.

What the change does: `ansible/install-server.yml` and `ansible/files/a11y-bootstrap.service` (the server from its own checkout, refreshed every ten minutes, read back over HTTP), `src/install-server-drift.ts` (the served files against `main`) and its hourly reading in `src/fleet-watch.ts`.

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
node --test src/install-server-drift.test.ts src/fleet-watch.test.ts src/control-owned/no-scheduled-install.test.ts
pnpm typecheck
pnpm test
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook --syntax-check -i ansible/inventory.example.yml ansible/install-server.yml
```

**Live check** (from the agents host; reads only, changes nothing): `node src/install-server-drift.ts` exits 0 and prints `CLEAN`, and `curl -fsS "http://$(cat ~/.config/a11ign/control-host):8099/deploy-pins.json" | sha256sum` equals `git show origin/main:deploy-pins.json | sha256sum`.
