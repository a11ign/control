# Worker release self-agreement reports (A11-668)

A `@a11ign/screenreader-worker` release proposed for `deploy-pins.json` `layers.nvda-worker` needs `src/worker-agreement/<version>.json` in the
pull request that moves the pin. `src/worker-release-gate.test.ts` refuses the pin without it, so the check is red before the chairman is asked.

The report is `{ "workerVersion": "<version>", "job": "<fleet job id>", "status": <the output of fleet job status <id> --json> }`. It must show:
the job `done`, at least 61 pages compared, overall self-agreement at least 99.5%, `focusOrder` at least 98%, and an incomplete share (`selfAgreement.incomplete.share`: the rows a sweep that hit its deadline did not reach in one of the two passes) of at most 2% of units, so a release cannot pass by cutting sweeps short. A report written before A11-694 has no `incomplete` and is refused: regenerate it.

1. Put the proposed release on the gate's boxes (two at least, eight at most) in **one call**, as a **trial** ([`docs/fleet-jobs.md`](../fleet-jobs.md#trial-a-candidate-worker-release-on-up-to-eight-named-boxes-a11-673-a11-699)): `pnpm run fleet:deploy -- --limit=<a>,<b>,... --trial=nvda-worker@<version> --trial-core=<full core sha> --allow-protocol-change` (the boxes deploy side by side, a pass never shares a box so two passes need two boxes, and `deploy-pins.json` stays as it is). The deploy prints one line per box and ends with `submit with --boxes <list>`: a box it dropped is named there, and it exits `6` when some boxes were dropped and some took the release.
2. Run a two-pass job over the dev set's 61 pages on them:
   `fleet capture submit --pages <dev set file> --boxes <the boxes the deploy reported as deployed> --passes 2 --trial nvda-worker@<version> --body-json docs/worker-agreement/frozen-page.body.json --label <ticket key>`. The report's `workerVersion` is the job's `trial.version`.
   The body file asks the worker for frozen-page mode (A11-697): a frozen page captured twice must be identical, so the gate captures it with outside requests blocked, the clock and randomness fixed, an empty storage state and a scroll pass. A worker older than that mode ignores the field.
3. When it is done, write the report: `fleet job status <id> --json`, wrapped as above, into `src/worker-agreement/<version>.json`. For a job that finished before the report carried `incomplete`, fetch it (`fleet job fetch <id> --to <dir>`) and take `fleet job agreement --dir <dir>/<id> --json` as the `status.selfAgreement`, with `state` and the rest of `status` from `fleet job status <id> --json`.
4. Commit it with the pin change. `fleet job diff <id>` names the pages that differ and `--page <url>` shows why.
5. Put the boxes back if the gate does not hold: `pnpm run fleet:deploy -- --limit=<a>,<b>,... --allow-protocol-change`, with no `--trial`, naming every box the trial deploy was given: one call puts them all back.

Reports live in `src/worker-agreement/` because the core's CI lays `src/` and not `docs/`. Versions pinned before the gate (listed in `src/worker-agreement/grandfathered.json`, with their ticket) need no report.
