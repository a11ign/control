# A11-1095, step 2 of 4: the free-memory figure, the longer `memory-low` line and the dashboard

Each box's free memory is sent as `a11y_fleet_box_memory_free_bytes` and shown as "Free memory by box" on "The boxes". A `memory-low` line names the running job, its reader and the largest program, and "Latest errors" shows the program.

Acceptance:

```bash
node --test src/fleet-figures/box-watch.test.ts src/fleet-figures/figures.test.ts src/fleet-figures/files.test.ts src/fleet-figures/push.test.ts
```

**What the block shows:** over a real job store, lease ledger and watch file in temporary folders: which job and reader a low-memory line takes, which boxes have a figure and in what unit, the line's exact text, and that the dashboard's pattern reads a line with a program and one without. No box is asked and nothing is sent.
