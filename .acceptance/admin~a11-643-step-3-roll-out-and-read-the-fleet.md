A11-643 (https://linear.app/a11ign/issue/A11-643/featworker-the-fleet-reads-pages-at-1920x1080-the-most-common-desktop), step 3 of 3: the fleet is rolled out to 1920x1080, and the one fleet reading is committed.

Acceptance:

```bash
doc=docs/fleet-reading-1920x1080.md
test -f "$doc"
# one row per inventory box (15), named by box and never by address
test "$(grep -c '^| a11y-worker-[0-9]* |' "$doc")" -ge 15
! grep -qE '192\.168\.[0-9]+\.[0-9]+' "$doc"
# the ten boxes that answered report 1920x1080, a 1920 wide viewport, a devicePixelRatio of 1, the worker code and protocol 25
test "$(grep -c '^| a11y-worker-[0-9]* | 1920x1080 | .* | 1920x1080 | 1920 x 1009 | 1 | .* | .* | .* | f5c4730476e28f22 | 25 |$' "$doc")" -eq 10
# the table has the workerCode and captureProtocol columns, and the all-box reading used the same pages as the smoke capture, sfgate included
grep -q '^| box | .* | provisionRevision | workerCode | captureProtocol |$' "$doc"
grep -q 'https://www.sfgate.com/' "$doc"
grep -q 'three pages x ten passes' "$doc"
# the five that did not answer are named and reported, not left out
for n in 2 3 4 5 11; do grep -q "^| a11y-worker-$n | not read: off the network" "$doc"; done
grep -q '^\*\*Verdict' "$doc"
# the pin the rollout deployed is the one on main
grep -qF '"version": "0.15.0",' deploy-pins.json
```

**What the block shows:** the reading is committed, has one row per inventory box, holds no address, gives ten boxes at 1920x1080 / 1920 x 1009 / `devicePixelRatio` 1 with `workerCode` and protocol 25, records that the all-box reading used the sfgate pages file, and names the five boxes that could not be read.

**What it does not show:** that the numbers are true. They were read from each box's `/health` and from fleet job `fj-20261217T050221Z-0aa20a` on 2026-12-17, which a reviewer re-reads with `fleet job fetch fj-20261217T050221Z-0aa20a --to <dir>` (each `results` record's `capture.environment`) and `pnpm run fleet:status -- --json`. The block also cannot show that boxes 2, 3, 4, 5 and 11 hold the mode: they were off the network and unread, so the ticket's done-when ("every worker") is not met and the pull request says `Refs`.
