# A11-1118: a box our power-off switched off is asleep in the figures and the error lines, whatever the sweep saw

Grafana's box states and `box-unreachable` lines now ask the asleep rule before the sweep's record. A sweep finding ends for a box that has answered or been woken since the sweep, and gives no line while the power-off's own lease is on the box. The power-off writes each box's stamp before it lets that lease go.

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-figures/silence.test.ts src/fleet-figures/figures.test.ts src/fleet-figures/files.test.ts src/fleet-asleep/asleep.test.ts src/fleet-auto-off.test.ts src/fleet-leases/booking.test.ts src/control-owned/no-scheduled-install.test.ts
```

**What the block shows:** the tests write the records into temporary folders and run the real reader, figures, error lines and power-off tick on them. No box is touched.
