# A11-651 step 1 of 3: a busy box is not a failed capture

The job service re-queues a page a box refused with 429, retries a timeout before the hard deadline once the box is idle, and takes a box that refuses or times out twice in a row off the job, with its pages moved to the other boxes.

Acceptance:
```bash
pnpm run typecheck
node --test src/fleet-jobs/runner-busy-box.test.ts src/fleet-jobs/runner.test.ts src/fleet-jobs/booking.test.ts src/fleet-jobs/recapture.test.ts
```
Both pass. `runner-busy-box.test.ts` replays the 2026-12-17 shape: one box answering 429 to everything beside two healthy ones; every page ends done and the sick box is dropped after 2.
