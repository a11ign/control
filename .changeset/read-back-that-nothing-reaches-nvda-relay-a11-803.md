---
"@a11ign/control": patch
---

The worker role's last firewall task now reads back, and fails on, anything that would let the network reach NVDA's relay (TCP 6837): a profile that is off or whose effective default inbound action is not Block, an enabled inbound allow rule for TCP 6837 (any program, a range, a list), an allow rule for any port and program, an allow rule for NVDA's program, or a read that did not complete. It only reads and lays no block rule: one broke capture on a box, for a reason not known (A11-803; `GHSA-pgj9-93hp-rgjq`).
