# Worker release self-agreement reports (A11-668)

A `@a11ign/screenreader-worker` release proposed for `deploy-pins.json` `layers.nvda-worker` needs `src/worker-agreement/<version>.json` in the
pull request that moves the pin. `src/worker-release-gate.test.ts` refuses the pin without it, so the check is red before the chairman is asked.

The report is `{ "workerVersion": "<version>", "job": "<fleet job id>", "status": <the output of fleet job status <id> --json> }`. It must show:
the job `done`, at least 61 pages compared, overall self-agreement at least 99.5% and `focusOrder` at least 98%.

1. Run a two-pass job over the dev set's 61 pages on a box running the proposed release:
   `fleet capture submit --pages <dev set file> --boxes 1 --passes 2 --label <ticket key>`.
2. When it is done, write the report: `fleet job status <id> --json`, wrapped as above, into `src/worker-agreement/<version>.json`.
3. Commit it with the pin change. `fleet job diff <id>` names the pages that differ and `--page <url>` shows why.

Reports live in `src/worker-agreement/` because the core's CI lays `src/` and not `docs/`. Versions pinned before the gate (listed in `src/worker-agreement/grandfathered.json`, with their ticket) need no report.
