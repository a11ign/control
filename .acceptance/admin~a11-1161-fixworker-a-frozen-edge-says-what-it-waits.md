# A11-1161 step 1 of 2: control accepts and names `edge-frozen`

A box's `edge-frozen` entry becomes one Grafana line naming the job and reader of the capture, with no `exit=` or `during=`. A captured job that failed with that fault adds no second line.

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-figures/box-watch.test.ts src/fleet-figures/figures.test.ts src/fleet-figures/push.test.ts src/fleet-figures/files.test.ts
```

**What the block shows:** the tests run the real box watch, error lines and sender on written records. No box is touched.
