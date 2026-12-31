---
"@a11ign/control": patch
---

A box put back by `fleet:own-nvda --put-back`, or by the program that ends an idle trial, is given to waiting jobs at once: the drift record is read again after the lease is let go. A `ready` job with fewer free boxes than passes now waits (and wakes sleeping boxes) instead of failing, and `fleet job status` says why each box is left out when no box is known to come free (A11-1166).
