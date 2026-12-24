# A11-928: removing our NVDA no longer fails when a process exits before it is stopped

`ansible/tasks/end-own-nvda.yml` stops each listed process object (`Stop-Process -InputObject`) and no longer looks its PID up again. A process that ended between
the listing and the stop is skipped, so the play goes on to end the others, restart the worker and remove the folder. A process that does not end still fails the play.

`ansible-playbook` and `pwsh` must be on `PATH`: without them the play tests skip, so the first line fails instead.

Acceptance:
```bash
command -v ansible-playbook && command -v pwsh
node --test src/own-nvda-play.test.ts
pnpm run typecheck
pnpm test
```
