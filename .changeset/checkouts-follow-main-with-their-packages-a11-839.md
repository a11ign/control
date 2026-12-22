---
"@a11ign/control": minor
---

Control's own checkouts can follow `main` together with their packages (A11-839, step 1 of 3). `src/checkout-follow/follow.ts` installs a new commit's packages in a staging folder before it moves the tree, so a failed install moves nothing. Two timers, not laid yet, keep the other two copies current when no fleet job is queued or running: `a11y-fleet-jobs-follow.timer` for `/root/fleet-jobs` (`ansible/fleet-jobs-follow-schedule.yml`) and `a11ign-fleet-cli-follow.timer` for the agents host's `fleet` command (`ansible/fleet-cli-follow-schedule.yml`). `fleet-cli-agents-install.yml` names the checkout where it now is, `~/.atomaut/fleet-cli`.
