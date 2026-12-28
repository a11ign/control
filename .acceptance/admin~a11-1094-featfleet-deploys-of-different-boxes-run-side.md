# A11-1094, step 2 of 2: deploys of different boxes run side by side

A deploy that names its boxes leases them and has a unit of its own; a run over the whole fleet still runs alone.

Acceptance:

```bash
pnpm run check --changed
```

**What the block shows:** the gated run and the unit's start for real, over a control machine in a temporary folder (real `sh`, `flock`, `git`, fleet lock, lease ledger and trial file; stand-ins for the host's service commands): two deploys of different boxes both start; two that share a box do not; a whole-fleet run is refused beside them and they beside it; `--wait` starts on release and leaves nothing at its deadline; the checkout is not moved under a running play in a file that play reads; a second ticket is refused our NVDA. No box is touched.
