# A11-901: a second run of a running play is refused, and a cut-off play is never reported as completed

What the change does: a play that is already running on the control plane refuses a second run, before anything is written and again under a `flock` at the start. A run whose unit was stopped or replaced, or that ended 0 with no `PLAY RECAP`, exits 7.

No test reaches a box or a control plane: the generated start command runs under `sh` and `flock` against stand-in programs, and the follower is fed its readings. It needs Node 24 (which reads TypeScript itself).

Acceptance:

```bash
node --test src/fleet-play-unit.test.ts src/fleet-supervised.test.ts
```
