---
"@a11ign/control": patch
---

`lab:job --qualify-sha` refuses, before `pending` is posted, where `atomaut state:path lab-jobs` does not answer with a path (A11-976). It used to run the gate twice and post `failure` twice, which a release reads as a regression.
