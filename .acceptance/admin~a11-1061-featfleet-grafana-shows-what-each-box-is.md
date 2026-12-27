# A11-1061, step 2 of 2: the worker's sample `recentErrors` is read whole

`src/fleet-figures/worker-recent-errors.json` is the same file as `screenreader-worker`'s `src/fixtures/recent-errors.json`, which that
repository's test holds its `/health` list to. The test feeds it to the box watch and checks every entry, one of each kind, arrives unchanged.

Acceptance:

```bash
node --test src/fleet-figures/box-watch.test.ts
```
