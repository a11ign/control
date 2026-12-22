---
"@a11ign/control": patch
---

The control plane needs no GitHub token. The fleet-hold check reads the `fleet-gated` rows unauthenticated where `gh` has no login. The gate heartbeat asks the agents host's event receiver instead of reading a comment nothing writes any more, repeats its message every 24 hours and fails its unit on a bad verdict. `gate-heartbeat-schedule.yml` deletes the dead token file (A11-831).
