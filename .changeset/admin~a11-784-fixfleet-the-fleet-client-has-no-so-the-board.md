---
"@a11ign/control": minor
---

`fleet status [--json]` (A11-784): the `fleet` client has a `status` command that prints `{ readAt, sweptAt, boxAlerts: [{ box, condition: "unreachable" | "off-build", since }] }`, read from the sweep's since-record (`a11y-fleet-sweep.timer`) by `overdueOf`, the one place the 24 h and 2 h thresholds are applied. It runs `src/fleet-box-status/remote.ts` on the control plane from `/root/control`, exits 0 whenever the record was read, and exits 1 with one stderr line when it cannot be trusted (no record, a record over 26 h old, or an unreadable manifest). It never writes. `fleet-cli-agents-install.yml` reads it back.
