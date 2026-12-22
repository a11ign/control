---
"@a11ign/control": minor
---

A box can be parked (A11-825): `ansible/park.yml -e box=<worker> -e state=parked|ready` writes `a11y_parked: "<date>: <reason>"` on the worker in the control plane's inventory. A parked box leaves `boxAlerts` and is listed in `fleet status --json`'s new `parked`; the sweep, `fleet:wake` with no names and `fleet:converge` do not wake it; fleet and lab jobs never take it by `ready` or a count; a fleet, facts or lab job that names it is refused with the reason. It stays in the inventory, and waking it by name still works.
