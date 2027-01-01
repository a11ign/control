---
"@a11ign/control": patch
---

Three captures in a row that fail with `page-never-drew` or `page-not-read` no longer take a box out of a job unless other boxes captured those pages (A11-1255). `fleet:drift --record` asks no box and exits 2 where the lease ledger cannot be written. A hand `fleet:drift` with `A11Y_WORKERS` takes each box's inventory name and leaves parked boxes out; where this host has no inventory it asks the control plane for one. `reset-checkout.yml` always moves a box's `main`, whatever `a11y_git_ref` says.
