A deploy of named boxes wakes the ones that are off, `fleet:wake` takes a leading `--` and works where there is no inventory, and a deploy stopped by SIGTERM or SIGINT gives its lease back (A11-1163).

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-deploy-runs/wake-named.test.ts src/fleet-deploy-runs/stop.test.ts src/fleet-wake.test.ts src/own-nvda-trial/gates.test.ts src/fleet-trial-waits/end-idle.test.ts
```
