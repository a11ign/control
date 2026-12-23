---
"@a11ign/control": patch
---

A capture answered with a 5xx whose `fault` is `foreign-window` is no longer lost (A11-910): the fleet job service writes no record and hands the page to another live box, once per capture, with the window's name in `bounces`. A second one is a failed record. Two in a row take a box off its job, and one page's window is counted once per box.
