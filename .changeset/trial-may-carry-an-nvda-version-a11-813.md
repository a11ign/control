---
"@a11ign/control": patch
---

`a11y_nvda` takes the wanted NVDA version: it installs that version when it is absent, keeps the other versions' folders (guidepup's installer deleted them), and returns the wanted one's folder. `fleet:deploy --trial` and `fleet capture submit --trial` take `--trial-nvda=<version>` for a candidate whose guidepup brings another NVDA than the manifest's. A read-only play, `ansible/nvda-relay-listener.yml`, passes only when something listens on TCP 6837 and only on loopback (A11-813).
