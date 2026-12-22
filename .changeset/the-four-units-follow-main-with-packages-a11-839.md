---
"@a11ign/control": minor
---

The four units that bring `/root/control` to `main` (auto-off, drift, sweep and the daily freeze) now run `src/checkout-follow/follow.ts` first, in place of their own `git merge` (A11-839, step 2 of 3). A merge that changes the lockfile reaches the control machine together with its packages, or not at all. Each unit names `/var/lib/a11y-checkout-follow` as a state folder.
