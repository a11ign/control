# A11-1246: the follower shares the checkout step's lock, and returns to main after a branch deploy

`follow.ts` does not move `/root/control` under a run that has passed the checkout step, and after a `fleet:deploy --ref=<branch>` has ended it puts the checkout back on `main` with its packages.

Acceptance:

```bash
node --test src/checkout-follow/shared-checkout.test.ts src/checkout-follow/return-to-main.test.ts src/checkout-follow/follow.test.ts src/fleet-deploy-runs/checkout-step.test.ts
```

**What the block shows:** on a real repository, with the real checkout step: a passed run holds the tree, the move is made under the step's lock, and a deploy's branch is returned to `main`. No box is touched.
