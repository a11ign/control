---
"@a11ign/control": patch
---

A fleet job is no longer lost to one box that does not wake (A11-834): a silent box is sent a packet again about every 20 to 37 s, a box that still does not come up is dropped by name and the job runs on the rest (`fleet capture submit --every-box` keeps the failure), and auto-off sees a job from the moment it is submitted, asking the queue once more directly before the shutdown.
