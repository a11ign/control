---
"@a11ign/control": patch
---

A freeze whose read-back finds a lever wrong is applied and read again, up to three attempts, before the box fails (A11-936). On 2026-12-24 Windows restarted `wuauserv` between the freeze and its read-back on ten boxes of an upgrade and failed them all. Each such attempt is printed, and what a later one had to change is recorded as put back. A lever still wrong after the third read-back fails the box with the same message as before.
