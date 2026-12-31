# A11-1151 step 2 of 3: control reads and shows an Edge crash

A `browser-crashed` line in Grafana ends with the exit code and the moment the box reports, and names the job and reader of the capture, or no job where the two clocks cannot tell which it was. A value of any other shape is left out. `fleet:logs` also brings back what Windows recorded of an `msedge.exe` crash, and no dump.

Acceptance:

```bash
node_modules/.bin/tsx --test src/fleet-auto-off.test.ts src/fleet-figures/box-watch.test.ts src/fleet-figures/figures.test.ts src/fleet-figures/push.test.ts src/fleet-figures/files.test.ts src/collect-logs-setup.test.ts src/collect-logs-edge-crashes.test.ts
```

**What the block shows:** the tests run the real box watch, error lines and sender on written records, and run the playbook's PowerShell under `pwsh` with stubbed events (those tests skip where `pwsh` is missing). No box is touched.
