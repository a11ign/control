---
"@a11ign/control": patch
---

The agents host's `fleet` command has an install path (A11-728): `ansible/fleet-cli-agents-install.yml` moves `~/.agent-org/fleet-cli` to control's `main` (or `-e fleet_cli_ref=`), installs the lockfile alone, rewrites the unchanged `~/.local/bin/fleet` wrapper, and reads back that `fleet job agreement` answers with exit 2 and `needs --dir` and that `fleet lease list --json` answers JSON, moving the checkout back to the recorded commit if not. The hand-placed October clone had no `fleet job agreement`.
