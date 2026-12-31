---
"@a11ign/control": minor
---

`fleet:deploy` and provisioning install the pinned build of our NVDA on every box, and a deploy fails on a box without it. `fleet:own-nvda -- --put-back` and `--off` put that build back instead of leaving the box without one. `fleet:own-nvda -- --fetch-pinned` puts the pinned build on the control machine.
