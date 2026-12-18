A11-699 (https://linear.app/a11ign/issue/A11-699/featfleet-trial-deploy-takes-a-list-of-boxes-and-deploys-them-in): `fleet:deploy --trial` takes up to eight boxes in one `--limit`, deploys them side by side, drops a box that fails and names it, and exits 6 when the trial was partial. A deploy without `--trial` still stops for every box when one fails.

Acceptance:

```bash
node --test src/fleet-jobs/trial.test.ts src/fleet-jobs/trial-recap.test.ts src/fleet-playbook.test.ts
```

**What the block shows:** 8 named boxes pass `trialBoxesRefusal` and `trialFlagsRefusal` and a ninth is refused, naming the cap of 8. The recap parser reports each box as deployed or dropped (failed, unreachable, or no PLAY RECAP line) and prints the `--boxes` list, with exit 6 for a partial trial. The real `ansible-playbook`, run on the real play headers of `ansible/deploy.yml` over three local hosts, finishes boxes a and c while b fails, in under 2x one box's time, and without `--trial` the same failure stops the play for a and c.
