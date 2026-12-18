---
"@a11ign/control": minor
---

`fleet:deploy --trial` takes up to eight boxes in one `--limit=<box>,<box>,...` (A11-699, was two) and deploys them side by side, so a gate's eight boxes take about as long as one instead of about forty minutes. A box that fails is dropped and the rest go on: `deploy.yml` has a second play for a trial, sharing the first one's body, that does not end the play for every host, while a deploy without `--trial` keeps `any_errors_fatal: true`. The deploy prints one line per box and a `submit with --boxes <deployed>` line, and exits `6` when some boxes were dropped and at least one took the release (`src/fleet-jobs/trial-recap.ts`). The trial-deploy procedure in `docs/fleet-jobs.md` and `docs/worker-agreement/README.md` is one call.
