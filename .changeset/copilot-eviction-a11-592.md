---
"@a11ign/control": patch
---

The fleet workers no longer carry a Copilot app whose window can take the foreground from the browser (A11-592). A new `a11y_copilot` module, run by `ansible/roles/worker/tasks/copilot.yml`, stops the apps' processes, removes and deprovisions the `Microsoft.Copilot` and `Microsoft.MicrosoftOfficeHub` packages, uninstalls the Win32 "Microsoft Copilot" app that the Edge updater installs, and fails unless all of it reads back gone. `fleet:provision` runs it last. `patch.yml` runs it after an upgrade's installs, and reports a failed eviction instead of stopping with the fleet on two builds. `provisionRevision` does not move.
