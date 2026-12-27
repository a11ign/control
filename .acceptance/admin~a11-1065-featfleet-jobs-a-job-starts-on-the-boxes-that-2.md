# A11-1065: `fleet job list` says when boxes are idle while jobs wait, and why

Step 2 of 2. When boxes are idle while jobs wait, `list` names them on stderr with the reason: a job needs all its boxes at once, a job is first in line and has not taken them yet, no waiting job can use them, or they are out of capture. `--json` on stdout is the same list. The control plane checks a submit's `allAtOnce`.

Acceptance:

```bash
node --test src/fleet-jobs/idle-boxes.test.ts src/fleet-jobs/idle-boxes-entry.test.ts src/fleet-jobs/partial-start.test.ts src/fleet-jobs/queue-replay.test.ts src/fleet-leases/grant.test.ts
```

**What the block shows:** `idle-boxes.test.ts` runs `list` over a real store and lease ledger in temp folders, one case for each kind of line, one for no line, one that `--json` on stdout is unchanged and one for a ledger that cannot be read. `idle-boxes-entry.test.ts` runs `remote.ts list` as a process, with a stand-in `ssh` for the inventory: it reads the inventory, drift and trial records itself, and says in one line when any of them cannot be read. The other files are step 1's two Done-when lines: a ten-box job with one box held starts on nine and takes the tenth, a one-box job behind it gets its turn, the all-at-once option waits, and the queue of 2026-12-27 replayed puts the nine idle boxes to work. No box is touched.
