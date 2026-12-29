A11-1134: `fleet:own-nvda` puts a trial worker and our NVDA on named boxes with one command (the build named by its run id, fetched when the control machine does not hold it) and puts them back with `--put-back`. Every gate of both plays is asked before a box is changed, and parked boxes outside `--limit` need no flag.

`ansible-playbook` and `pwsh` must be on `PATH` for `deploy-own-nvda.test.ts`, or its play tests skip, and a skip is not a pass. The run takes about a minute.

Acceptance:

```bash
node --test src/fleet-own-nvda.test.ts
node --test src/own-nvda-trial/gates.test.ts src/own-nvda-trial/release.test.ts
node --test src/deploy-own-nvda.test.ts
node --test src/fleet-trials.test.ts src/fleet-patch.test.ts
grep -n "fleet:own-nvda -- --put-back" docs/fleet-jobs.md
```
