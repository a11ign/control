A `fleet:deploy` of named boxes asks the layer-2 gate only about the boxes it names, and nobody is told to wake a parked box (A11-1175).

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-deploy-runs/gate-boxes.test.ts src/fleet-deploy-runs/wake-named.test.ts src/own-nvda-trial/gates.test.ts src/fleet-asleep/asleep.test.ts src/fleet-status.test.ts
```
