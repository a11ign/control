# A11-1248, step 1 of 4: control's checks, its stop command and its failed unit

`fleet:stop` ends one hung fleet play; `fleet status` lists a failed gate heartbeat; `check --changed` runs the tests that list a directory on every `.ts` edit; two real-play tests and two fleet-jobs tests no longer depend on the host they run on.

Acceptance:

```bash
pnpm run check --changed
```

**What the block shows:** the real `ansible/fleet-stop.yml` over stand-ins for `systemctl` and `journalctl` stops a running play and sends no `stop` for an ended unit, a service of the same prefix, a pattern or no name; a failed heartbeat, and a systemd that cannot be asked, are entries the board's reader accepts; an edit of a `.ts` file selects the scanning test and not the scanning module; a play started by `fleet-playbook.test.ts` keeps its remote files in the test's folder. No box and no fleet play is touched.
