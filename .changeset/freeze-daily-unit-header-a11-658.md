---
"@a11ign/control": patch
---

The daily freeze unit's header comment and `Description=` now name the Copilot eviction that the play it starts has run since A11-604 (A11-658). Nothing the unit runs changes. After merge, run `pnpm run fleet:freeze-schedule` on the control plane so the installed copy matches the repository again; until then the unit-drift reading shows `a11y-fleet-freeze-daily.service` as `differs`.
