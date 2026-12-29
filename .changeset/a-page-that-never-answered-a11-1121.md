---
"@a11ign/control": patch
---

A capture whose page never answered (`page-never-answered`: its renderer crashed while it loaded, or gave no reply) no longer counts against its box unless another box of the job captured the same page.
