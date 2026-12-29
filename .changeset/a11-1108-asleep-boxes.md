---
"@a11ign/control": patch
---

A box that the idle power-off switched off, and that has not failed a wake since, is shown as `asleep` in `fleet:status`, `fleet status` and Grafana, holds no fleet write, and a write play that would reach it is refused with the `fleet:wake` command.
