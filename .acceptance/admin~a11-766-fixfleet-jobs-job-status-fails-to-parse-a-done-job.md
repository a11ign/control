A done job's 17 KB `status` answer reaches a pipe whole (the control plane's entry points flush before they exit), an answer that is cut short is named as unreadable and not as unreached, and a `ready` or count job with no box it may use queues instead of failing on arrival.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile >/dev/null; node --test src/fleet-jobs/exit.test.ts src/fleet-jobs/remote-flush.test.ts src/fleet-jobs/cli-status-unreadable.test.ts src/fleet-jobs/runner-no-ready-box.test.ts'
bash -c 'set -euo pipefail; n=$(node src/fleet-jobs/exit.fixture.ts | (sleep 0.5; cat) | wc -c); test "$n" = 17143'
```
