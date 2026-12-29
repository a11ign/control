---
"@a11ign/control": patch
---

A box that the idle power-off switched off is shown as `asleep` in Grafana and gets no `box-unreachable` line, also when the sweep found it silent or while it is still being switched off. The power-off now writes each box's stamp before it lets the box's lease go.
