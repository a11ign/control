A11-694 (https://linear.app/a11ign/issue/A11-694/fixfleet-self-agreement-report-counts-deadline-cut-channels-as). The self-agreement report counted a channel whose sweep hit its deadline as disagreement, and rows that differ only by U+FFFC as different.

What the change does: a channel with `observed.<channel>.complete === false` in either compared pass is compared over the rows both passes reached, and the rows one pass did not reach are reported under `selfAgreement.incomplete`; U+FFFC and one adjacent comma are removed from every item before comparing; the worker release gate refuses an incomplete share over 2% (and a report with none); `fleet job agreement --dir <fetched job>` recomputes a finished job's report locally.

Acceptance:

```bash
set -euo pipefail
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm test -- src/fleet-jobs src/worker-release-gate
# live, read-only: fetch the job the ticket names and recompute its report
D="$(mktemp -d)"; fleet job fetch fj-20261217T161035Z-30ceab --to "$D"
node src/fleet-jobs/cli.ts job agreement --dir "$D/fj-20261217T161035Z-30ceab" | grep -E 'incomplete \(rows not reached\)'
rm -rf "${D:?}"
```

**What the block shows:** the tests pin U+FFFC normalisation, the incomplete rule and share, the 2% gate (2.00% passes, 2.01% and a missing share are refused), the status line and the local command; the live line prints the share of unreached rows.

Closes A11-694
