# A11-1061: Grafana shows what each box is doing, the jobs waiting for boxes, and how long captures take

Figures and one line for each box error are made from the records the control machine already keeps, and sent from the agents host, with the dashboard `grafana/the-boxes.json`.

Acceptance:

```bash
node --test src/fleet-figures/figures.test.ts src/fleet-figures/box-watch.test.ts src/fleet-figures/push.test.ts src/fleet-figures/files.test.ts src/fleet-auto-off.test.ts
```

**What the block shows:** over a real lease ledger and job store: each box's state, the job and capture figures, boxes idle while jobs wait and for how long, each error kind once, and nothing private; a monitoring door that is closed, silent or answers 500 ends within the limit and loses no line; the power-off decides the same with the box watch working or failing. No box is touched.
