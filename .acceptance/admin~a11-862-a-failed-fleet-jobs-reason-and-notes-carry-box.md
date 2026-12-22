# A11-862: a failed fleet job names its boxes and never their addresses

What the change does: a named job whose boxes do not come up, a count or `ready` job whose chosen boxes are all dead, and a facts read that fails each say the box by name. No IPv4 address reaches the job's reason or notes.

No test sends a packet or reaches a box: the wake, the probes, the capture ledger, the clock and the play are stand-ins. It needs Node 24 (which reads TypeScript itself).

Acceptance:

```bash
node --test src/fleet-jobs/boxes.test.ts src/fleet-jobs/dropped-at-start.test.ts src/fleet-facts/read.test.ts
```
