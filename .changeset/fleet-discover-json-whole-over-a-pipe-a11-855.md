---
"@a11ign/control": patch
---

`fleet:discover` exits only once its report has gone out (A11-855): over a pipe or ssh, a long `--json` answer was cut and did not parse. Exit codes are unchanged.

With `--json --enroll`, what was enrolled is now said on stderr, so stdout is the JSON alone.
