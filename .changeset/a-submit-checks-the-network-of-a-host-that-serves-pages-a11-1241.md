---
"@a11ign/control": patch
---

`fleet capture submit` refuses a job whose pages this host serves while the host is losing network connections (20 new connections to github.com:443, one failed or 1 s or more), as `capture_fleet.py` does (A11-1241).
