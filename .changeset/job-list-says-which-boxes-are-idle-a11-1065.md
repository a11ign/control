---
"@a11ign/control": patch
---

`fleet job list` says on stderr when boxes are idle while jobs wait, and why; `--json` on stdout is unchanged. The control plane also refuses an `allAtOnce` that is not `true`, or that stands beside `ready`.
