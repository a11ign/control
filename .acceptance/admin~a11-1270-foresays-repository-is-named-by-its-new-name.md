# A11-1270 step 2 of 4: the compute server fetches Foresay from `a11ign/foresay`

Both addresses of `compute-server.yml` take the repository's new name, and the play repoints a clone that is on the server already: `update: false` returns as soon as a clone is there, whatever it was cloned from.

Acceptance:

```bash
node_modules/.bin/tsx --test src/compute-server-provision.test.ts
bash -c 'set -euo pipefail; test "$(git grep -I -l "a11ign/announcement-emulator" -- ":!.acceptance")" = docs/adr/0001-the-fleet-is-frozen-between-deliberate-upgrades.md'
```

**What the block shows:** the play's real tasks run in a temporary folder against stand-ins: a clone of another address is repointed and stays on its commit, and a second play on a complete server changes nothing. The search leaves only an old decision. No server is touched.
