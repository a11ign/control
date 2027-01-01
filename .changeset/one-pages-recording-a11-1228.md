---
"@a11ign/control": patch
---

The compute server's gate takes `recording <pass> <page> [<browser version>] [--large]` (A11-1228): one page's recording and records of a finished pass as a `.tar.gz` that can be replayed, its size said first and over 256 MiB only with `--large`. The `foresay-server` command that asks it is now in this repository, with the play that installs it on the agents host.
