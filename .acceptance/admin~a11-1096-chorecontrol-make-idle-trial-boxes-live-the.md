# A11-1096: the fleet guide says idle trial boxes are live

The board's half (release v0.500.12) and the end timer are on the agents host. `docs/fleet-jobs.md` says since when, and no longer says either is missing.

Acceptance:

```bash
grep -q 'Live since 2026-12-29 02:12:31 UTC' docs/fleet-jobs.md &&
  grep -q 'from release v0.500.12' docs/fleet-jobs.md &&
  ! grep -nE 'Nothing is ended until|its half is a change of its own|until it is live' docs/fleet-jobs.md
```

**What the block shows:** the guide holds the date and the board release, and the sentences that called the board's half or the timer missing are gone. The live readings are in the pull request's body: a reviewer's checkout cannot repeat them.
