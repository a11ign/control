---
"@a11ign/control": patch
---

`fleet:deploy` no longer sends the control checkout's branch name to a box (A11-948). From a control-only branch the box failed with `pathspec ... did not match`, and from a detached control checkout `git branch --force HEAD` was refused, leaving a later deploy to read back the trial commit. Every deploy now leaves a box on the core's `main` at the target commit, and refuses a box whose local `main` holds commits that exist nowhere else.
