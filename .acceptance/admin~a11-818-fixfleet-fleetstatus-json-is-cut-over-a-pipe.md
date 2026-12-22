A11-818 (https://linear.app/a11ign/issue/A11-818/fixfleet-fleetstatus-json-is-cut-over-a-pipe-or-ssh-bare-processexit). `fleet:status` ended with a bare `process.exit` straight after writing its report, so `--json` over a pipe or ssh was cut.

What the change does: `main()` in `src/fleet-status.ts` ends with `exitWhenFlushed` (`src/fleet-jobs/exit.ts`). Exit codes are unchanged.

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
node --test src/fleet-status-exit.test.ts src/fleet-status.test.ts src/fleet-jobs/exit.test.ts
pnpm run typecheck
pnpm test
```

**What the block shows:** `fleet-status-exit.test.ts` runs the command itself against 150 unreachable loopback workers, reads it late through a pipe, and requires the whole report (more than 65,536 bytes, 150 rows) and exit code 1. With the bare `process.exit` back, 65,536 bytes arrive and it fails. `pnpm test` runs only `scripts/**`, so the `node --test` line is the one that runs these tests.

Closes A11-818
