---
"@a11ign/control": patch
---

The figures the fleet sends each minute take about 2 seconds to read again, not 20. The search for failed updates named its units by a pattern, for which `journalctl` reads every unit name in the journal; it now asks for the lines of `ansible-playbook` and picks the update units itself.
