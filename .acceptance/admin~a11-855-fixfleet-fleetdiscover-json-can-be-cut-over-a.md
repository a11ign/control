A11-855 (https://linear.app/a11ign/issue/A11-855/fixfleet-fleetdiscover-json-can-be-cut-over-a-pipe-or-ssh-bare). `fleet:discover` ended with a bare `process.exit` straight after writing its report, so a long `--json` answer read over a pipe or ssh was cut.

What the change does: `main()` in `src/fleet-discover.ts` ends with `exitWhenFlushed` (`src/fleet-jobs/exit.ts`), and with `--json --enroll` what was enrolled is said on stderr, so stdout is the JSON alone. The same wait covers a throw after the report. Exit codes are unchanged.

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
node --test src/fleet-discover-exit.test.ts src/fleet-discover.test.ts src/fleet-enrol.test.ts src/fleet-jobs/exit.test.ts
pnpm run typecheck
pnpm test
```

**What the block shows:** `fleet-discover-exit.test.ts` runs the command itself, from a copy of `src` with an empty inventory, against a loopback `/health` server that answers as 254 workers. Read late through a pipe, the report must arrive whole (more than 65,536 bytes, 254 `unknown` findings) with exit code 1; with the bare `process.exit` back, 65,536 bytes arrive and it fails. With `--json --enroll`, stdout must parse, stderr must name an enrolled worker, and the exit code must be 0. With an inventory that has no `a11y_workers` group, enrolment throws, and the whole report must still arrive with exit code 1. All three cases run on Linux only. `pnpm test` runs only `scripts/**`, so the `node --test` line is the one that runs these tests.

Closes A11-855
