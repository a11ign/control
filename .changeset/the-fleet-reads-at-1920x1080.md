---
"@a11ign/control": patch
---

The fleet reads pages at 1920x1080 and 100% scaling (A11-643). `worker_display_mode` moves from 1024x768, `worker_display_scale_percent` pins the scaling and the DPI is read back before and after the mode, the display logon task is registered by `display.yml` so a patched box keeps the mode, and provisioning lays the two control files the stamp hashes before it stamps. `deploy-pins.json` moves `core.commit` to `1699241ae` (a11ign/a11ign#5781) and `layers.nvda-worker` to 0.15.0, the release whose capture window is 1920x1080 and maximised; this package's `package.json` and `pnpm-lock.yaml` move with it. Merging moves no box: a deploy and a provision do.
