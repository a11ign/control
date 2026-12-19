---
"@a11ign/control": minor
---

A trial has a lifecycle (A11-732). `fleet:deploy --trial` goes to every ready box unless `--limit` names a subset (printed as a `WARNING`), has no box cap, and needs `--owner=<ticket key>`; the boxes it takes are recorded on the control plane with their owner and start, and `fleet:status` prints `TRIAL` and `TRIAL ORPHANED` lines (and `trials` in `--json`) for a trial whose owner has had no fleet job for 2 h. `deploy.yml` moves a guest's core checkout through one converge step (`ansible/tasks/converge-checkout.yml`, `src/checkout-converge.ts`): a deploy without `--trial` puts a box ahead of, or diverged from, the manifest's core on the pinned commit, and a trial core must be the pin or a branch tip. `fleet capture submit --trial` accepts `--boxes ready` or a count. The top-level `fleet` usage line lists `job diff` and `job agreement` (A11-734).
