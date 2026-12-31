A run of `provision-role.yml`, `patch.yml` or `deploy.yml` through `fleet:*` leaves parked boxes out by itself and says which; `--allow-offline` for a box that is not parked leaves that box out (A11-1180).

Acceptance:
```bash
node_modules/.bin/tsx --test src/fleet-parked-runs/leave-out.test.ts src/fleet-deploy-runs/gate-boxes.test.ts src/fleet-deploy-runs/wake-named.test.ts src/own-nvda-trial/gates.test.ts src/control-owned/patch-playbook.test.ts
```
