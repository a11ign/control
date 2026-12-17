A11-673 step 2 of 3: control can try a candidate worker release on two named boxes (a trial), so 0.19.0 can be measured for self-agreement while the rest of the fleet and `deploy-pins.json` stay on 0.15.0.

Acceptance:

```bash
cd "$(git rev-parse --show-toplevel)" && pnpm run typecheck && node --import tsx --test src/fleet-jobs/trial.test.ts src/fleet-jobs/runner.test.ts src/fleet-jobs/drift.test.ts src/fleet-playbook.test.ts
```

The trial tests: the deploy flag refusals and the extra vars the play gets (`fleet-playbook.test.ts`); the trial decision for each case (`src/fleet-jobs/trial.test.ts`); a runner test where a trial job starts on and keeps a box whose only difference is the trial code while the same job without a trial still fails (`runner.test.ts`).
