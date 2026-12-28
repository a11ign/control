---
"@a11ign/control": minor
---

Deploys of different boxes now run side by side, kept apart by their boxes' leases, each in a unit of its own. A deploy of named boxes, a put-back included, leases its boxes and is refused at once when one is held, or waits with `--wait <minutes>`; `--lease=<id>` runs it under a lease the caller holds. A whole-fleet deploy, provision, patch and recover still run alone. `pnpm run fleet:own-nvda` puts our NVDA on named boxes for a ticket, or takes it off, and records it; the playbook is no longer run by hand.
