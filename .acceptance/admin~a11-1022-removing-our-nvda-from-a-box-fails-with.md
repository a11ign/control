A11-1022: removing or replacing our NVDA on a box no longer fails halfway when a process outside the install holds a file of it, or works in its folder. The play looks before it deletes, reboots a box that holds one (one box at a time, never one that is busy), and fails if one is still held, naming the files and any holder it can see (`holder not identified` when it sees none: not every process shows its modules).

`ansible-playbook` and `pwsh` must be on `PATH`, or the play tests skip, and a skip is not a pass. The run takes about 15 minutes.

Acceptance:

```bash
node --test src/own-nvda-play.test.ts
```
