# A11-1094, step 1 of 2: every reader and shared record copes with several deploys

Nothing runs side by side yet. The fleet lock holds one claim per run, `trials.json` is written only over the text that was read, auto-off and the checkout follow count a box deploy's unit, and `--record-put-back` finds a run by its boxes.

Acceptance:

```bash
pnpm run check --changed
```

**What the block shows:** over the real lock step, `flock` and trials file in temporary folders, with stand-ins for `systemctl` and `ssh`: two claims for separate boxes each end only their own; two writers of the trial records both keep their change; `--record-put-back --limit` finds its own run; auto-off counts a box deploy's unit. No box is touched.
