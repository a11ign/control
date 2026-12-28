Grafana's **The boxes** shows how many whole minutes each copy of control (`control`, `fleet-jobs`, `fleet-cli`) has been behind `main`, and one closed word for why (A11-1068, step 3 of 3). The control machine's two copies come with `remote.ts figures`, and the agents host's own from the sender. See `docs/fleet-jobs.md`, "The boxes in Grafana".

The first block covers the figures, both ways they are sent, and the panel. The second covers what the updaters write down for them (about 1 minute).

Acceptance:

```bash
node --test src/fleet-figures/copies.test.ts src/fleet-figures/figures.test.ts src/fleet-figures/files.test.ts src/fleet-figures/push.test.ts
node --test src/checkout-follow/follow.test.ts src/checkout-follow/update-by-play.test.ts src/checkout-follow/alerts.test.ts
```
