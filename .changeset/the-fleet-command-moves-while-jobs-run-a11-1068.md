---
"@a11ign/control": patch
---

The agents host's `fleet` command moves to `main` while fleet jobs run (A11-1068). Each version is installed in a folder of its own and one link is switched to it, so a command that is running keeps the version it started with; old versions go 25 hours after they were replaced. The job service's copy still waits for a gap.
