The package's tests run in three shards in CI (`pnpm run check --part=suite --shard=<i>/<n>`, A11-1085, step 1 of 2). A shard that ran no test, wrote no summary or ran another number of files than it was given fails. The own-NVDA test is four files in `src/own-nvda-play/`; where a file stays held, its copy of the play no longer waits the real 10 s, and the reboot stand-in ends the holder of the box it reboots.

The first command runs the check's own tests (the split, the judging of a shard, and what CI may name). The second runs the two two-box tests and one held-file test on the real play; it needs `ansible-playbook` and `pwsh` (about two minutes). Without them the play tests are reported as skipped, which is not a pass.

Acceptance:

```bash
node --test scripts/check/shard.test.ts scripts/check/ci.test.ts scripts/check/plan.test.ts scripts/check/run.test.ts
node --test --test-name-pattern='two boxes that hold|a box that fails before|a file still held after' src/own-nvda-play/boxes.test.ts src/own-nvda-play/held.test.ts
```
