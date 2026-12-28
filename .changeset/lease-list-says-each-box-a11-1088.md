---
"@a11ign/control": patch
---

`fleet lease list --json` also says of each box whether it is out, and why, and whose trial it is on (`boxes`). When a record cannot be read, `boxes` is null and `boxesUnread` says why.
