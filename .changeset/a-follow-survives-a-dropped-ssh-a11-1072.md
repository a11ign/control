---
"@a11ign/control": patch
---

A dropped ssh no longer ends a deploy's follow: the read is asked again. `fleet:deploy -- --record-put-back` records a finished put-back without deploying again, so its boxes stop being listed as `TRIAL` (A11-1072).
