# A play puts our NVDA on named boxes, and takes it off (A11-814, step 7 of 13)

`ansible/own-nvda.yml` installs one pinned build of our NVDA (`ansible/files/own-nvda.json`) beside guidepup's on the workers `--limit` names, or removes it.
It refuses the whole fleet, a limit naming a host that is no worker, a busy worker and a build that is not the pinned one; it checks the archive's hash before
unpacking and every file after. An NVDA of ours that an idle worker still runs is ended by PID and the worker restarted.

The test runs the play whole with ansible against two fake boxes, with `win_powershell`, `win_copy` and `win_shell` stood in; the PowerShell is the play's own,
run under `pwsh`. It needs `ansible-playbook` and `pwsh`, and says it skipped without them. **It has not run on a Windows box** (see the pull request).

Acceptance:

```bash
node --test src/own-nvda-play.test.ts
ansible-playbook -i ansible/inventory.example.yml --syntax-check ansible/own-nvda.yml
```
