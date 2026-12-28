---
"@a11ign/control": patch
---

The worker role's Edge policy sets `UserFeedbackAllowed`=0, so Edge no longer says "Send feedback button removed from toolbar" into a capture on a new profile. It reaches a box only by `fleet:provision`, not by a worker deploy (A11-1046).
