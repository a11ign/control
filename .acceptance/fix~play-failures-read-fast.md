A failed deploy, patch or provision is still found, a deploy of named boxes included, and the journal is never asked for units by a pattern.

Acceptance:
```bash
set -e
pnpm install --frozen-lockfile
node --test src/fleet-figures/figures.test.ts src/fleet-figures/push.test.ts src/fleet-figures/files.test.ts src/fleet-figures/silence.test.ts src/fleet-figures/copies.test.ts
pnpm typecheck
```
