# Worker release self-agreement reports (A11-668)

A `@a11ign/screenreader-worker` release proposed for `deploy-pins.json` `layers.nvda-worker` needs `src/worker-agreement/<version>.json` in the
pull request that moves the pin. `src/worker-release-gate.test.ts` refuses the pin without it, so the check is red before the chairman is asked.

The report is `{ "workerVersion": "<version>", "job": "<fleet job id>", "status": <the output of fleet job status <id> --json> }`. It must show:
the job `done`, at least 61 pages compared, overall self-agreement at least 99.5% and `focusOrder` at least 98%.

1. Put the proposed release on two named boxes, as a **trial** ([`docs/fleet-jobs.md`](../fleet-jobs.md#trial-a-candidate-worker-release-on-two-named-boxes-a11-673)): `pnpm run fleet:deploy -- --limit=<a>,<b> --trial=nvda-worker@<version> --trial-core=<full core sha> --allow-protocol-change` (a pass never shares a box, so two passes need two boxes, and `deploy-pins.json` stays as it is).
2. Run a two-pass job over the dev set's 61 pages on them:
   `fleet capture submit --pages <dev set file> --boxes <a>,<b> --passes 2 --trial nvda-worker@<version> --label <ticket key>`. The report's `workerVersion` is the job's `trial.version`.
3. When it is done, write the report: `fleet job status <id> --json`, wrapped as above, into `src/worker-agreement/<version>.json`.
4. Commit it with the pin change. `fleet job diff <id>` names the pages that differ and `--page <url>` shows why.
5. Put the boxes back if the gate does not hold: `pnpm run fleet:deploy -- --limit=<a>,<b> --allow-protocol-change`, with no `--trial`.

Reports live in `src/worker-agreement/` because the core's CI lays `src/` and not `docs/`. Versions pinned before the gate (listed in `src/worker-agreement/grandfathered.json`, with their ticket) need no report.
