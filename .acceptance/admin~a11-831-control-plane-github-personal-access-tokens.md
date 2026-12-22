# A11-831 step 1: the hold check and the gate heartbeat need no GitHub token

What the change does: `readFleetGatedIssues` still asks `gh`, and reads the rows unauthenticated only when `gh` is missing or was never logged in (a rejected credential is still a refusal). `gate-heartbeat.ts` asks the agents host's event receiver, repeats its message every 24 hours and exits 1 on a bad verdict. `gate-heartbeat-schedule.yml` deletes the old token file behind a guard on `/root/control`.

Every test injects `fetch`, so nothing here reaches GitHub, the agents host or the control plane. It needs `ansible-playbook`.

Acceptance:

```bash
node --import tsx --test src/fleet-hold-read.test.ts src/gate-heartbeat.test.ts src/fleet-playbook.test.ts
cd ansible && ansible-playbook -i inventory.example.yml --syntax-check gate-heartbeat-schedule.yml
```
