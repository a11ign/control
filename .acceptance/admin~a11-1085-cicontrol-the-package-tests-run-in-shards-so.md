The second slow package test is split in three (A11-1085, step 2 of 2): `src/checkout-follow/fleet-jobs-install-play*.test.ts` (the moves that succeed, the refused and failed versions, the plays cut short) over one host fixture, with all 24 titles kept and no second waited between the play's tries. The weights in `scripts/check/slow-tests.ts` are CI's times of a sharded run.

The first command runs the check's own tests (the split over shards, and what CI may name, for any count in the matrix). The second runs the 24 moves on the real play; it needs `ansible-playbook` (about five minutes). Without it they are reported as skipped, which is not a pass.

Acceptance:

```bash
node --test scripts/check/shard.test.ts scripts/check/ci.test.ts scripts/check/plan.test.ts scripts/check/run.test.ts
node --test src/checkout-follow/fleet-jobs-install-play.test.ts src/checkout-follow/fleet-jobs-install-play-failures.test.ts src/checkout-follow/fleet-jobs-install-play-cut-short.test.ts
```
