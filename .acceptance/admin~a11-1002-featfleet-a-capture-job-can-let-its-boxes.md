# A11-1002: a capture job can let its boxes idle first, and capture every page on each box

`fleet capture submit` takes `--idle-before <minutes>` (the job leases its boxes, sends them nothing for that long, then captures) and `--each-box` (every page once on each leased box).

Acceptance:

```bash
node --test src/fleet-jobs/idle-before.test.ts src/fleet-jobs/each-box.test.ts
```

**What the block shows:** over a real store and lease ledger with a handed-in clock: the order lease, idle, capture, with nothing sent to the boxes during the idle; cancel while idling ends the job and frees the lease; one record a page a box, and no capture moving off a lost box; restart and lapsed-lease behaviour; status, manifest and refusals. No box is touched.
