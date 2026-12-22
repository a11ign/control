---
"@a11ign/control": patch
---

A parked box no longer refuses every deploy (A11-813). The inventory reader took the `a11y_parked: "..."` line that `park.yml` writes for a YAML block, so it named the box `a11y_parked`, and `fleet:deploy` refused to build a command from that name. Only a key with nothing after its colon opens a block now.
