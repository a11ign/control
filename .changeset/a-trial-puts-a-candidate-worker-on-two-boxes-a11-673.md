---
"@a11ign/control": patch
---

A candidate worker release can be tried on two named boxes before the manifest moves (A11-673): `fleet:deploy -- --limit=<box>,<box> --trial=nvda-worker@<version> --trial-core=<sha>` puts it there, and `fleet capture submit --boxes <box>,<box> --trial nvda-worker@<version>` runs a job that may capture on them. `deploy-pins.json` is untouched, the drift check still reports the boxes as off the manifest, and every job without `--trial` is refused them as before. The job's manifest and `fleet job status --json` carry the trial.
