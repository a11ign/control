A trial goes on and comes off whatever commit the control machine is on, also when `control` moves between its two plays (A11-1154).

Acceptance:

```bash
node_modules/.bin/tsx --test src/plane-commit/moved-between.test.ts src/plane-commit/run-at.test.ts src/plane-commit/held-run.test.ts src/own-nvda-trial/left-on.test.ts src/fleet-own-nvda.test.ts src/fleet-deploy-runs/checkout-step.test.ts src/fleet-trial-waits/end-idle.test.ts
```
