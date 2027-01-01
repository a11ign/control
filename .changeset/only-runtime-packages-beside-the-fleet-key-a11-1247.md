---
"@a11ign/control": patch
---

The control machine holds no development tools beside the fleet key (A11-1247): the layer repair installs with `--prod --ignore-scripts`, the fleet layer no longer brings `@a11ign/toolchain`, four playbooks read and write inside their own checkout, and `reset-checkout.yml` refuses to point the control machine's checkout at another repository.
