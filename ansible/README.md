# Fleet operations

Provision, update, restart and diagnose N bare-metal capture workers from the control plane.

```bash
pipx install ansible-core                       # 2.18+ — Debian's apt version is too old for Windows SSH
ansible-galaxy collection install -r requirements.yml -p ~/.ansible/collections   # every collection, from git at a pinned tag; see requirements.yml

cd ansible                                      # in a checkout of a11ign/control
ansible-playbook deploy.yml                     # git pull + pnpm install --frozen-lockfile + restart + PROVE it took
ansible-playbook deploy.yml -l a11y-worker-3    # one box
ansible-playbook restart.yml -l a11y-worker-3   # the remedy for a wedged worker -- one box; -l is required (#1829)
ansible-playbook provision.yml                  # drives the PowerShell (today's path)
ansible-playbook provision-role.yml             # the ported role (see "The role" below)
ansible-playbook collect-logs.yml               # every worker's logs, into runs/worker-logs/
ansible-playbook nvda-relay-listener.yml        # read-only: NVDA's relay (TCP 6837) listens on loopback only. Warm NVDA first: no listener is inconclusive (A11-813)

ansible-playbook wake.yml                       # power the fleet on (magic packet + wait for /health)
ansible-playbook sleep.yml                      # power it down, REFUSING any box mid-capture

ansible-playbook auth-leak-check.yml -l a11y-worker-3   # ADR 0038's leak check, ONE box, restored after (#2399)

python3 check-modules.py                        # do the module ARGUMENTS exist? syntax-check cannot tell
```

The fleet is defined once, in `inventory.yml`. Everything else derives from it:

```bash
eval "$(pnpm run --silent fleet:env)"           # exports A11Y_WORKERS from the inventory
pnpm run doctor                                 # now sees the whole fleet
```

**`inventory.yml` is gitignored, not deleted.** Real addresses, in a public repo (#54) — it is restored
from the secrets store at bring-up on the control plane, and `inventory.example.yml` is the committed
stand-in: same worker names and group structure, placeholder addresses. `inventory-example-parity.test.ts`
keeps the two in shape-sync. A checkout with no restored inventory reports an honest "no fleet declared"
rather than a plausible wrong answer — see `fleet-env.mjs`'s `inventoryWorkerUrls`/`namedInventoryWorkers`.

## What this replaces

`worker:deploy` is `utmctl file push` plus a `utmctl` reboot, keyed on a VM UUID. It has no host
parameter and fails immediately off macOS. So a bare-metal worker had **no code-delivery mechanism at
all** except a human opening an elevated PowerShell on the box — fine at one machine, and the reason a
fleet drifts at twelve.

Drift is not cosmetic here. `environmentKey()` puts browser and OS versions in the **capture cache key**,
so a split fleet fragments the corpus, and `fleet-consistency.mjs` records how that presents: *"the cache
merely stopped hitting, which reads as ordinary churn rather than as a split fleet."* Three clones of one
UTM image mostly agreed. Twelve independently-purchased, independently-updating mini PCs will not.

The UTM VMs keep their own lifecycle through `worker-ctl.sh` and are **not** managed from here.

## The role

`roles/worker/` is `provision-nvda-worker.ps1` ported to modules, split by concern:

| tasks file | what it owns |
|---|---|
| `packages.yml` | Node (LTS resolved ONCE on the control plane, so a fleet cannot straddle a release), MinGit, the repo |
| `account.yml` | the worker account, and credential-free auto-logon — including the `LimitBlankPasswordUse` assertion |
| `powershell-native-image.yml` | the NGEN native image of PowerShell's engine, built only where `ngen display` says there is none (#2672) |
| `policy.yml` | Edge, notifications, OneDrive, screensaver (Windows Update is `freeze.yml`'s, A11-205) |
| `firewall.yml` | the worker port, SSH, and the allow-app alert that would block the whole desktop; its last task (`firewall_readback`, A11-803) only reads, and fails when a profile is off or allows inbound by default or an enabled inbound allow rule could admit NVDA's relay (TCP 6837). It lays no block rule: one broke capture on a box, for a reason not known |
| `edge-version.yml` | the pinned Edge (from `deploy-pins.json`), installed in a block whose `always:` freezes, and the detector that reports when the updater is not frozen |
| `freeze.yml` | **every lever that stops a self-updater**, values included: Windows Update, Medic, the Store, Defender's signatures, the Edge updater. Run on every provision, daily by `ansible/freeze.yml` (which then runs `copilot.yml`), and in `always:` of `patch.yml`. A lever read back wrong is frozen again, up to three attempts in all, before the box fails (A11-936). Installs nothing (A11-205) |
| `freeze-attempt.yml` | one attempt at the freeze: every lever applied, then read back. Imported only by `freeze.yml` |
| `nvda.yml` | pnpm install, guidepup, NVDA (refused unless it is the manifest's), the Speech Viewer, and NVDA's update checks off |
| `tasks.yml` | `a11ycheck`, the display-mode logon task, and removing `a11ybootstrap`; imports `worker-task.yml` first |
| `worker-task.yml` | `a11ysrv` on the published launcher. `deploy.yml` runs this same file before it restarts the task, then reads the action back (A11-204) |
| `bespoke.yml` | sleep/NIC power, Defender and browser profiles — via the `a11y.worker` modules |
| `verify.yml` | start it and prove it serves |

**The HKLM/HKCU split is load-bearing.** Elevated tasks are `become: true` (SYSTEM); the HKCU ones
deliberately are not, because an SSH session is already `witness`. Becoming SYSTEM for those writes
*SYSTEM's* hive — the screensaver stays on for the account that actually runs captures, and nothing
reports a thing.

**`provision.yml` and `provision-role.yml` both exist on purpose.** The script is 816 lines, 39% of them
comments recording things that have already cost days, and it cannot be tested in CI. Deleting it before
the role is proven equivalent means finding the gaps one silent capture at a time. Prove parity first:

```bash
ansible-playbook provision-role.yml -l a11y-worker-1 --check --diff   # safe now; see "Check mode"
ansible-playbook provision-role.yml -l a11y-worker-1
# then compare against a script-provisioned box:
#   /health.environment  — browser, NVDA, guidepup, OS, protocol
#   provisionRevision    — the machine-checkable equivalence test
pnpm run capture:check --worker=http://<box>:8765
pnpm run evidence:check http://<box>:8765
```

`provisionRevision` is a **capture cache key**, and it currently hashes the script files. Retiring the
script necessarily moves it and invalidates all 2,122 cached captures — so bundle that with any pending
`CAPTURE_PROTOCOL_VERSION` bump and recapture once. A full recapture measured 3 h 46 m across three
workers.

**The steps with no first-class module became OUR modules**, in `collections/ansible_collections/a11y/worker/`
— `a11y_nvda`, `a11y_speech_viewer`, `a11y_power_timeouts`, `a11y_nic_power`, `a11y_defender`,
`a11y_onedrive`. "No module exists" is not the same as "this must be inline script": a module on
`Ansible.Basic` honours `--check`, validates its arguments, reports a real diff, and computes `changed`
from state rather than asserting it. See that collection's README.

**Three things are deliberately NOT ported, and one of them never can be.**
`apply-foreground-lock-timeout.ps1` is the permanent one: `SystemParametersInfo` needs a thread that can
change the foreground window, and Ansible's own FAQ says the scheduled-task route "can only be used to
run commands, **not modules**" — SSH lands in session 0 exactly as WinRM does, so no module however well
written can do it. `run-server.cmd` re-applies it per session, which works. The other two are judgement:
`diagnose-nvda-worker.ps1`, because its product is ordered verdicts with fixes and `assert` fails fast,
which is the opposite behaviour; and `build-lean-worker-image.ps1`, because offline DISM servicing has no
module and it builds an ISO rather than configuring a host.

## Deliberate fleet upgrade

**Nothing on a box upgrades by itself** ([ADR 0001](../docs/adr/0001-the-fleet-is-frozen-between-deliberate-upgrades.md)). Every box stays on the versions in `deploy-pins.json` until a person edits that manifest and
runs the upgrade (the chairman, or the owner for the worker-code pins only, under the gate in the [2026-12-17 amendment](../docs/adr/0001-the-fleet-is-frozen-between-deliberate-upgrades.md#amendment-2026-12-17-a11-670-the-owner-moves-the-worker-code-pins)), and then all boxes move together in one run. The manifest holds the Windows release, build and cumulative-update KB (`windows`), Edge (`edge`), NVDA (`nvda`), Node (`node`) and the
worker code (`layers.nvda-worker` and `core.commit`; the expected `/health.code` is derived from them, never written down). The Intel display driver is the one pin that stays in
`roles/worker/defaults/main.yml`, because no box reports its version and that file's hash is what puts it in the capture cache key.

To upgrade the fleet:

1. **Edit `deploy-pins.json` in a pull request and merge it.** Merging moves no box. `nvda.version` and `core.commit` move together (NVDA arrives with guidepup, from the core's lockfile). `windows.kb` is
   the cumulative update that produces `windows.build`, so the run lands on that build and not on whatever Microsoft published after the edit. **When the release changes,** the Installation Assistant lands
   a box on the release's *current* build whatever the manifest says, so `windows.build` must be the build the Assistant produces: a box that lands above the manifest fails the run, by name, and is not rolled back.
2. **Read the plan:** `pnpm run fleet:patch` prints, per box, what it would do (`a feature update first`, or `ABOVE the manifest`) and changes nothing.
3. **Run it:** `pnpm run fleet:patch -- --apply`. It runs, in order, and stops at the first one that fails, naming the box:
   - the upgrade's own gates (`patch.yml --preflight`): a box that is busy, did not answer, or is above the manifest's Windows build refuses the run **before any code is delivered**;
   - `deploy.yml`, the worker code the manifest pins, with its own read-back;
   - `patch.yml`, **one box first**, and the rest together only once it reads back on the whole manifest, if every box reads exactly the manifest's Windows build (otherwise one at a time; `any_errors_fatal`): refuse the box if it is capturing or ABOVE the manifest; lift the Windows freeze; bring Windows to the manifest's release (the
     Installation Assistant, when the box is on an older release) and to exactly its KB; restart if Windows asks; install the manifest's Node, NVDA and Edge and the display driver pin through the role's own task
     files; freeze again in an `always:`; read the box back, and fail it if it differs from the manifest;
   - a closing read of **every** box against the whole manifest (the reading `pnpm run fleet:drift` makes), which fails the run on any difference and on any box that does not answer (a box that was just
     restarted is asked again for up to five minutes). Under `--limit` it reads the boxes the run touched, and says so.
4. **If it stops,** the output names the box and nothing is rolled back. Fix it and run `fleet:patch -- --apply` again, or `--limit=<box>` for that box: a box already on the manifest is checked and left as it is.

What stops a run: a box that is busy, a box that is not parked and did not answer (wake it first: the closing read fails on a box it could not read; a parked box stops nothing and is left out), a box **above** the manifest (never rolled back; edit
the manifest to catch up with it, or decide what becomes of the box), a freeze that did not read back, or a box whose build, Edge, NVDA or Node is not the manifest's at the end. A box above the
manifest by revision only (`/health` reports no revision) is refused by `patch.yml` when its turn comes, not by the gates. Defender's signatures are refreshed on every box, every run; they are not
a manifest field and not part of the closing read.

**Between upgrades the boxes are watched, and re-frozen.** `fleet:freeze-schedule` installs two control-plane timers, and `fleet-sweep-schedule.yml` a third (read them with `systemctl list-timers 'a11y-fleet-*'` on the control host):

| timer | runs | what it does |
|---|---|---|
| `a11y-fleet-drift.timer` | hourly | `src/fleet-drift.ts --record`: reads every box's Windows build, Edge, NVDA and worker code against the manifest and writes `runs/fleet-drift.json`. **Read-only.** A box that is asleep is unread, not a difference. A parked box is not asked and is named in `parked`; a difference made by an owned trial is marked `trial` and does not fail the unit; drift fails it once it is 2 h old (see below). `fleet:watch` mirrors the record for the chairman's announcement channel. A `fleet:deploy` without `--trial` that read a box back also starts the service, and `fleet:patch` starts it again once `patch.yml` has run (A11-951). |
| `a11y-fleet-freeze-daily.timer` | hourly, 04:11 to 23:11 UTC, until every working box has been frozen that day | `src/fleet-leases/freeze-daily.ts`, which runs `freeze.yml` on the boxes it can lease: the freeze levers, then the Copilot eviction (`copilot.yml`), idempotent, no installs. It wakes a working box that is off and leaves a parked one alone; `runs/fleet-freeze-day.json` is the record (see below). |
| `a11y-fleet-sweep.timer` | every 15 minutes (:05, :20, :35, :50) | `src/fleet-sweep.ts` (`fleet-sweep-schedule.yml`): a sweep runs when none has, the last is a day old, or a fleet job ended since. It wakes silent boxes, reads the fleet and writes `/var/lib/a11y-fleet-sweep/since.json`, the since-record behind `fleet:status` and `fleet status --json` (`boxAlerts`, A11-784). Installs nothing on a box. |

`pnpm run fleet:status` and `pnpm run fleet:drift` exit 3 on any difference from the manifest, and a box that differs is out of capture: `lab:job` reads the workers it needs just before it dispatches and leaves a
drifting one out of a whole-fleet pool (a job that names one is refused). The idle-off timer powers workers off and the drift check never wakes one, so a box seen off the manifest that then sleeps keeps its last
difference in the record until it answers and agrees.

**A box on a trial is not drift (A11-835).** `fleet:deploy --trial` records each box it lands on in `/var/lib/a11y-fleet-trials/trials.json`. The drift check, the sweep, `fleet:status` and `fleet status`
excuse that box's worker code and NVDA, and nothing else, while all of these hold: the box serves the trial's code; its NVDA is the one `--trial-nvda` named; the trial started, or its owner's last fleet job ended,
under 2 h ago, or one is queued or running; and the trial is under 48 h old. Anything else, a trial file or a job store that cannot be read included, is drift, and the record's `trialRefusals` says why.
The records are on the control plane: `pnpm run fleet:drift` on another host excuses nothing and says so (`fleet:status` reads them from anywhere).
An excused difference stays in `runs/fleet-drift.json`, marked `trial: "<owner>"`, because the job service reads that list to keep ordinary jobs off the box. `fleet:status`, `lab:job` and the closing read of
`fleet:patch` stay strict: captures still stop on a trial box.

**When the drift unit fails.** With `--record`: on drift at least 2 h old (each difference carries `since`), on a manifest it cannot read, and on a lost previous record. The 2 h are there because a trial deploy
writes its records after its last box. `pnpm run fleet:drift` by hand exits 3 at once. `--record` also fails the unit, with exit 2 and no box asked, when the lease ledger's directory is missing or cannot be written (A11-1255): run it here, not on another host.

**The freeze's day, and when its unit fails (A11-835).** A firing works on the working boxes not yet frozen today, and with none left it touches nothing. It waits up to 45 minutes for leases, freezes the boxes that
are up, then wakes the silent ones and freezes those; auto-off powers them down again. What it could not freeze is left to the next firing. `runs/fleet-freeze-day.json` holds the day: `frozen`, `putBack`, the boxes still
to do (`unreachable`, `failed`, `leased`, `unfinished`), `parked`, and `missed`. The unit fails:

- at once, and until the box is frozen, when a lever (after three attempts, A11-936) or the Copilot eviction did not hold;
- from 20:00 UTC, when a working box has not been frozen that day. Earlier it is only named, because a later firing may still freeze it.

A lever the freeze's own read-back finds wrong is frozen again in the same run, up to three attempts, and each is printed as `attempt N of 3`.

A lever that was put back and held is not a failure, nor is a Copilot app that was removed. `putBackTally` counts them, per lever and per box, by the day. Two are expected, because Windows undoes them itself after a
restart: `PcaPatchDbTask` is enabled again within minutes, and `wuauserv` is sometimes set back to manual about 13 minutes later. Any other is printed as `not on the expected list`.

A `missed` box stays listed over midnight, until it is frozen or parked. `pnpm run fleet:freeze` by hand writes `runs/fleet-freeze-last-run.json` instead, and does not change the day.

**What reaches the board.** The board reads `boxAlerts` of `fleet status --json` and nothing else, so each failure is an entry there, one per box however many checks it fails: a box over the sweep's thresholds
(`check: "sweep"`), a `missed` box (`"freeze"`), a difference the drift check has seen for 2 h that is still there (`"drift"`), a checkout of control that is stale or broken (`"copy"`, A11-839, `docs/fleet-jobs.md`), and a failed control-plane unit that is about no box (`"unit"`, A11-1248,
`src/failed-units/`: `a11y-gate-heartbeat.service`, which can tell nobody else when its Telegram token dies; its `box` is `control-machine:<unit>`). `condition` is `unreachable` for a box the freeze could not reach and `off-build` for
the rest, the two the board knows; `reason` says what happened. If the freeze's day is over 36 h old, `fleet status` refuses and names the timer, as it does for a stale sweep; it also refuses when the day's file or `runs/fleet-drift.json` is damaged.

`fleet:patch` refuses while the freeze unit runs. A box under a long capture keeps a firing waiting 45 minutes of each hour, so start the patch in the gap before the next :11.

`fleet status --json` carries `trials` (`[{ box, owner, release, startedAt, owned, unownedSince, ... }]`) and `trialsUnread` (why the trial file could not be read, or `null`). A box off the build only for its
trial is not in `boxAlerts`; when the trial lapses it is there at once, with the time it left the build.

## Stopping a hung play (A11-1248)

```bash
pnpm run fleet:stop -e unit=a11y-fleet-provision-role      # the exact unit the refusal of a second run prints
```

`fleet-stop.yml` takes one unit of a play (`a11y-fleet-<play>`, or `a11y-fleet-deploy-<run id>`) and nothing else, refuses one that is not in progress, prints its
description, start time and last journal lines, stops it and reads the state back. It touches no lease, lock or trial record: a command still watching exits 7 and gives its
hold back, and otherwise the hold lapses. A box may be left mid-reboot, so run the play again.

## The display stays on (A11-993)

A display that turns off has Edge count every window as covered, so the next page is hidden from its first moment, and a reader that sends no operating system input
finds no document. The role sets the timeout on AC to never and leaves the display on. The same two steps on their own, without running the role:

```bash
pnpm run fleet:display -- --limit=a11y-worker-10            # read: the timeout and the display's state; no setting changed, no input sent
pnpm run fleet:display -- --limit=a11y-worker-10 --apply    # set never, wake the display, read both back
```

Both are read from Windows, because a timeout of 0 does not light a display that is already off. The state is asked for in the desktop session; no answer is
`unreadable`, never `on`. It refuses a box that is capturing and does not restart the worker. `fleet facts show` has the timeout in `display off after`.

## Check mode

`--check` is safe on this role. It was not, and the fix is worth recording because the trap is easy to
walk back into: `win_powershell` *supports* check mode by handing `$Ansible.CheckMode` to your script —
**acting on it is the script's job**. Twelve tasks did not, so a dry run really uninstalled OneDrive and
really changed `powercfg`.

| tasks | under `--check` |
|---|---|
| the six `a11y.worker` modules | correct — written for it |
| `win_regedit`, `win_user`, `win_group_membership`, `win_scheduled_task`, `win_firewall_rule`, `win_acl`, `win_lineinfile`, `win_file`, `win_path`, `win_get_url`, `win_unzip` | correct |
| 4 read-only `win_powershell` | run, and only read — architecture, node path, guidepup version, task read-back |
| 2 mutating `win_powershell` | **guarded** — `NotifyOnListen` and the node move check `$Ansible.CheckMode` |
| `win_shell` | **skipped** (`supports_check_mode = $false`) |

The `win_shell` skips are honest rather than a gap: `pnpm install`, `git clone` and `guidepup setup` are
commands, not reconcilable state, so there is nothing for a dry run to predict.

```bash
ansible-playbook provision-role.yml -l a11y-worker-1 --check --diff
```

## The installs are pnpm, from the lockfile (#2299)

The lab (`tasks/run-job.yml`) and both worker install sites (`deploy.yml` and the role's `nvda.yml`) run
`corepack pnpm install --frozen-lockfile`, so the lockfile is still the SPECIFICATION (a manifest that
disagrees refuses, exit 1, `ERR_PNPM_OUTDATED_LOCKFILE`) and every machine installs what CI tested.

- **The Windows workers run pnpm** (measured 2026-09-24 on `a11y-worker-2`, Node 24.20.0, NTFS): corepack
  ships in the Node zip, fetches the version `packageManager` pins, and needs nothing installed on the box;
  a frozen install took ~20 s; packages are hard-linked from `%LOCALAPPDATA%\pnpm\store` (link count 2)
  because the checkout and the store share the C: volume. "Keep npm from an exported lockfile" was the
  fallback and was not needed. A Node major that stops bundling corepack (announced for Node 25) makes
  `worker_node_version` a bump that must also provide pnpm.
- **The first install on a machine removes the npm-made `node_modules`, once** (recognised by npm's hidden
  `node_modules/.package-lock.json`). pnpm installed over it keeps every npm-hoisted package, and hoisting is
  what lets an undeclared import resolve.
- **pnpm 10 does not run dependency scripts** (esbuild, ffmpeg-static). Nothing here needs them; a change
  that does must say so in `pnpm-workspace.yaml`.
- The two worker sites carry the SAME script, and `worker-install-sites-match.test.ts` pins it.

## Powering the fleet, because it is not meant to run 24/7

Twelve mini PCs idling is real power for no evidence, so **off is the resting state** — the same
position `doctor` already takes for stopped UTM guests.

```bash
ansible-playbook wake.yml -l a11y-worker-3     # magic packet, then wait until it serves /health
ansible-playbook sleep.yml                     # graceful shutdown, skipping anything that is capturing
```

`sleep.yml` **refuses a busy worker and says so.** A capture is 12–520 s of screen-reader work with no
way to resume it, and from the host a killed box looks like a flaky worker rather than like us —
`local-vm.ts` learned the same rule for the VM pool. `-e a11y_force_sleep=true` overrides it.

`wake.yml` runs entirely on the control plane (`connection: local`): a sleeping box has no sshd and no
Python, so every task addresses it by MAC and by HTTP. It uses **`community.general.wakeonlan`**, not
`community.windows.win_wakeonlan` — the latter sends the packet *from* a Windows host, and this control
plane is Linux. One word apart, and only one of them can work here.

### A box that does not wake is parked (A11-825)

```bash
ansible-playbook park.yml -e box=a11y-worker-2 -e state=parked -e "reason='no answer to Wake on LAN, needs a physical check'"
# after the physical check: wake it by name, patch it, then return it
ansible-playbook wake.yml -l a11y-worker-2
pnpm run fleet:patch -- --apply --limit=a11y-worker-2
ansible-playbook park.yml -e box=a11y-worker-2 -e state=ready
```

A parked box stays in the inventory (`a11y_parked: "<date>: <reason>"`, written only by `park.yml`). `fleet:status` says it once,
`fleet status --json` lists it under `parked` and not `boxAlerts`, the drift check does not ask it, `fleet:watch` leaves it out of a build incident, the sweep, `fleet:wake` with no names and `fleet:converge` do not wake it,
and no fleet or lab job takes it by `ready` or a count. A fleet, facts or lab job that names it is refused with the reason. `wake.yml -l` and
`fleet:wake -- <box>` still work. `fleet:provision`, `fleet:patch` and `fleet:deploy` leave a parked box out by themselves, say which, and need no flag (A11-1134, A11-1180): the run is over every box that is not parked, whether or not the parked one answers. A parked box named in `--limit` is in the run, which is how it is patched back in. A box that is off and not parked still refuses a run that would reach it. `--allow-offline=<box>` for a box that is not parked is honoured: the box is left out, the run goes on over the others, and it stays as it is until it is provisioned or patched (`fleet:patch` still fails its closing read, exit 3, because that box has not been shown to be on the manifest). The wrapper passes the list as `-e a11y_leave_out=<box>,<box>`; a play started by hand on the control plane leaves out only what that variable names.

Four prerequisites, **all enforced and read back** (#3230), and each fails the play for the worker, by name:

1. **Firmware Wake-on-LAN.** Not a console visit on a Lenovo: the installed OS reaches the BIOS through
   `root\wmi` (`Lenovo_BiosSetting`, `Lenovo_SetBiosSetting`, `Lenovo_SaveBiosSettings`), so
   `a11y_wake_prereqs` reads the value and repairs any value other than `Primary` (`firmware_wol_value`'s
   default) to `Primary`, `Disabled` and `Automatic` alike, then reads it back (#3457). `Automatic` selects the
   network-first boot sequence (`wake.yml`), and #3250's cycle woke worker 6 under `Primary` where #3241's
   failed under `Automatic`. A box that is not a Lenovo, or
   whose classes are absent, reports `not-read` / `unreadable` and is never called ok. The earlier sentence
   here, "nothing can automate it -- the box is off and has no OS to ask", was true of a box that is off and
   wrong of one being provisioned.
2. **The adapter armed to wake, in TWO places.** `a11y_nic_power` sets the adapter's own property
   (`WakeOnMagicPacket`) *and* arms the device (`powercfg /deviceenablewake`, Device Manager's "Allow this
   device to wake the computer"), then reads `powercfg /devicequery wake_armed` back. The second is what
   stopped worker 4: the firmware and the adapter property were both on and Windows disarmed the device at
   every shutdown. The module also reads `*WakeOnMagicPacket=1`, `*WakeOnPattern=0` and `*EEE=0`, and warns
   of the trap already recorded: its registry fallback originally wrote `PnPCapabilities = 24`, which
   Microsoft documents as *also* preventing the adapter from waking the computer. It writes `8` now.
3. **Fast Startup must be off**, or many boards never truly reach S5 and never wake.
   `a11y_power_timeouts` turns hibernation off, which disables Fast Startup as a side effect, and
   `a11y_nic_power` now reads `HibernateEnabled` back. That is a real dependency between two modules, not a
   coincidence — do not "tidy" the hibernation setting.
4. **The adapter holds a DHCP address and nothing else.** A static or link-local address is named and
   removed by `a11y_wake_prereqs`; it is how worker 6 came up where nobody was looking.

**What provisioning does not claim.** Every worker is reported `wake-armed, UNPROVEN`, never `ok`: the arming
says Windows will honour a packet, and only a real cycle (box off, one magic packet from the agents host,
`/health` 200 on its reserved address within `WAKE_DEADLINE_MS`) says it comes back. A play cannot power a
box off mid-run, so that proof is `fleet-wake.mjs`'s `woken` outcome, not this role's: the role reads
`runs/fleet-wake-proof.json` (#3227) in the checkout it runs from, with the parser the asleep report uses, and says
`PROVEN` only for a worker that ledger holds. No ledger file yet is `UNPROVEN`. A read that fails (module missing,
file unreadable, text that is not a ledger) is `wake-armed, proof UNREAD` with the reason: it says nothing about the
box, the recap counts it `ignored`, and provisioning carries on.

## Network boot and the firmware boot order (#3387)

`a11y_boot_order` takes network/PXE boot out of a worker's firmware boot order, on a Lenovo and on an HP, so a
PXE server on the workers' LAN cannot take a boot. The exposure is in this repository's own files:
`autounattend.xml` is served over PXE and its `WillWipeDisk` makes the install hands-off.

**It is ON by default (#3492).** `worker_enforce_boot_order` (`roles/worker/defaults/main.yml`) is true, so a
provision writes the box's own order with its network members taken out (REMOVED on Lenovo, MARKED `(Disabled)` on
HP) and reads the stored value back; a read-back that is not the target fails the play for that worker by name. It
shipped off (#3387) and was run by hand on 13 workers (#3388), then on workers 4 and 6 (#3400, #3389). **`false` is
how to read without writing:** `-e worker_enforce_boot_order=false` reports the order and calls no setter. The claim
stays "set and read back", never "a PXE hijack is impossible".

- **Names and values come from the box.** Lenovo: `Lenovo_BiosSetting` to read, `Lenovo_SetBiosSetting` then
  `Lenovo_SaveBiosSettings` to write. HP: `HP_BIOSOrderedList` in `root\HP\InstrumentedBIOS` to read,
  `HP_BIOSSettingInterface.SetBIOSSetting(Name, Value, Password)` to write. A setting not found by name is
  `unreadable`, and the result lists the boot-looking items the box did have. **The HP form was read on ten HP
  ProDesk 600 G4 DM workers and tried on worker 7** (#3404; [Understanding HP BIOS Settings](https://developers.hp.com/hp-client-management/doc/understanding-hp-bios-settings)
  is the interface): `UEFI Boot Order`, `IsReadOnly 0`, `Size 4`, stored `HDD:M.2:1,HDD:USB:1,NETWORK IPV4:EMBEDDED:1,NETWORK IPV6:EMBEDDED:1`.
  **HP's ordered list applies a value only when it carries ALL its members:** a two-member value (the disks
  only) answered `Return 0` and left the list unchanged, while a full-length value applied at once with no restart,
  permuted or with the network members suffixed `(Disabled)`, the notation the box itself prints. So the HP
  write sends every member and marks the network ones; it is never a removal, and `Return 0` alone is not
  success (the read-back is). A BIOS password makes either write fail by name, and this repository holds none.
- **The words:** `ok` / `changed` (the stored order omits Network and nothing is left unshown), `order-set`
  (it does, with a caveat the result names), `needs-change` (network is in the order and nothing was written),
  `not-read` (neither vendor), `unreadable`, and `failed` (a refused write, or a read-back that is not the
  target).
- **Wake on LAN is read beside the order and never rewritten.** `Automatic` starts its sequence with Network
  (`wake.yml`), so an order without Network may not hold on a woken box. `Primary` wakes through the stored
  order. Where the sequence a wake uses is not SHOWN to omit Network (a Lenovo `Automatic` with no
  `Automatic Boot Sequence` item to read, any HP box, a disabled or unread value) the status is `order-set`,
  never `ok`. `a11y_wake_prereqs` is what changes `Automatic` to `Primary` (#3457, after #3250's proof on worker 6).
- **A second reading:** `bcdedit /enum firmware` lists the UEFI entries a box will try. A firmware that rebuilds
  its own order at boot can make it disagree with the vendor setting, and a disagreement also keeps the status
  at `order-set`. The vendor setting may only reach this list at the next restart.
- **The rebuild path after enforcement.** Network boot is also how a box is REBUILT (`autounattend.xml`, and
  `os-rollback.yml`'s one-time firmware `BootNext` when the rollback window is closed). The module takes network
  out of the ORDER (removes it on Lenovo, marks it `(Disabled)` on HP) and never deletes an entry; `network_entry_addressable` says, from `bcdedit`, whether a network
  entry still exists for a `BootNext` to point at, per box and per run. **Per vendor, today, this is UNREAD:**
  whether Lenovo or HP firmware keeps the entry once it is out of the order is exactly what #3388's first read
  will show. Where it says `no`, a PXE rebuild of that model is a console visit, and `ceo` and the chairman rule
  on that with the fact in hand.
- **The claim is the SETTING, not the behaviour.** "Boot order set and read back", never "a hijack cannot
  happen": no test boots a box with a PXE server answering, because that test would run the disk wipe.
- **Merging it moves `provisionRevision`.** The module is a HASHED provisioning input, so the fleet reads
  INCONSISTENT until the next `fleet:provision`. That is expected, not a regression.

## The leak check: one worker, a fake credential, and the box put back (#2399)

ADR 0038, Constraint 4 asks a question only a real screen reader on a real desktop can answer: **does NVDA speak text
inserted through the browser protocol's `Input.insertText`?** Its typed-character default is ON, so if it does, the
design's first defence (the login is not in the transcript to start with) does not hold and the scrub is the only one.
`auth-leak-check.yml` reads that on ONE box, from the control plane (the only machine holding the fleet key):

```bash
cd ~/control/ansible                               # in the control plane's checkout
ansible-playbook auth-leak-check.yml -l a11y-worker-3
ansible-playbook auth-leak-check.yml -l a11y-worker-3 -e leak_rehearse_exit=2   # walk the restore, capture nothing
```

It refuses a capturing worker, stops `a11ysrv`, and runs `scripts/auth-leak-check.mjs` four times from a one-shot task in
the interactive session, against a leak worker it starts with `FAKE_USER`/`FAKE_SECRET` in that process's environment:
the real run (`login-quiet --stage written`, exit 0), control 1 (`login-echo --stage raw`, EXACTLY 1), control 2
(`login-echo --stage written`, exit 0 with a redaction count of at least 1), and the **central reading**
(`login-quiet --stage raw`: exit 1 means NVDA speaks inserted text, and it goes to `ceo` at once). The restore is the
play's own `always`, so it runs on every exit path: the one-shot task is removed, the script and the transcript are
deleted after both values are counted in them and in `server.log` (`grep -c`, and a non-zero count fails the play),
the leak worker is killed, `a11ysrv` is started, and the play then waits for the worker to be **ready**, not merely
answering. The assertions on the four readings come AFTER that, so a bad reading cannot leave the box out of service.

Three things the playbook does that look like choices and are not:

- **It does not use `tasks/run-interactive.yml`.** That file registers its task `run_level: highest`, which provisioning
  needs. `a11ysrv` is `limited` because `nvda_noUIAccess.exe` cannot read elevated windows, and an elevated worker
  captures nothing, silently: `login-quiet` would read clean because nothing was said. The one-shot task here is the same
  pattern at the worker's own run level.
- **The fake values are in a script file, never on a command line.** A PowerShell transcript's header records the host
  application's full command line, so a value in the task's arguments would fail the `grep -c` by construction. They are
  the ADR's public canaries; a real credential never goes near this file.
- **`-e leak_rehearse_exit=N` is the dry read of the restore path.** The script exits `N` right after `a11ysrv` is stopped,
  so the restore runs against the real box for exit 1 and exit 2. Both were walked on `a11y-worker-3` on 2026-09-25:
  each restored the worker on the code it served before (`ca705aa378d70828`), with the task removed, the files deleted
  and no `node` process or persisted variable left behind.

**Measured by the leak check (#2399, 2026-09-25, `a11y-worker-3`, repo head `ed6e887df`, worker code `e19f726ecd7d245e`,
node v24.20.0, `ok=26 failed=0`).** The four readings, from one run of `auth-leak-check.yml` (10:09:09Z to 10:13:08Z):

| reading | fixture / stage | exit | examined | redactions |
|---|---|---|---|---|
| real | `login-quiet --stage written` | 0 (`CLEAN`) | 1 file, 64 announcements | 0 |
| control 1 | `login-echo --stage raw` | 1 (`LEAK: FAKE_USER (contiguous, raw)`) | 1 file, 75 announcements | 0 |
| control 2 | `login-echo --stage written` | 0 | 1 file, 75 announcements | 2 |
| **central** | **`login-quiet --stage raw`** | **0 (`CLEAN`)** | 1 file, 64 announcements | 0 |

**The central reading is exit `0`: on this run NVDA did not speak the text inserted through `Input.insertText`, so ADR
0038's first defence held.** The two controls are what make that `0` mean something: control 1 exiting exactly `1` shows
the detector can see a leak in the raw stage, and control 2's two redactions show the scrub removes it. `grep -c` for
either value read `0` in the transcript and `0` in `server.log`, and the restore left the worker serving the code it
served before, ready, with the fleet CONSISTENT. **What this is not:** one run, one box, one fixture, 64 announcements,
NVDA at its typed-character default (ON, as read on that box). It is a measurement of that page on that box, not a proof
over other pages or other boxes' NVDA settings.

Why it is the SECOND run: the first (2026-09-25, box checkout `4c7010c20`, worker code `ca705aa378d70828`) took no
reading, because every authenticated capture failed inside the worker with `HTTP 500: fetch failed` (12 of 12 over three
runs), from `connect ECONNREFUSED 127.0.0.1:9222` in `pageSocketUrl` (`packages/nvda-worker/src/auth-flow.mjs`): Edge
listens about half a second after it is spawned and the driver asked for `/json/list` once, straight away. The unit
tests drove a fake browser that was already listening, so none could see it. #2475 made the driver wait for its port;
this run is on the code that has that wait.

## Driving the LAB, not just the workers

The inventory has a second group. `a11y_lab` is CT 121 on the Proxmox host — the container holding the
capture corpus, the venv, the trained scorer and the `a11y-corpus` deploy key. It is here because it
EXISTS, not because it captures: `wake.yml`, `sleep.yml`, `deploy.yml` and `provision*.yml` all target
`a11y_workers` and are unaffected.

```bash
pnpm run lab:job -e job=train                   # named jobs only; see lab-job.yml for the catalogue
pnpm run lab:job -e job=capture-real-pages -e worker=a11y-worker-2 -e role=training -e shard=0/4
pnpm run lab:status                             # every a11y-job-* unit and its state
pnpm run lab:status -e job=train                # one job, systemd's view + its journal + its own progress file
pnpm run lab:clear-failed -e job=everything    # clear ONE failed job unit (read its journal first); refuses a sweep, #2180
```

> **Run these from YOUR machine, not from the control container.** `a11y_lab` authenticates with
> `~/.ssh/<lab key filename>`, the Proxmox key, which lives on the operator's laptop and is deliberately not
> on CT 120 — control holds the FLEET key, for the Windows workers, and ADR 0012 keeps those separate. Run
> `lab:job` from CT 120 and it fails with
> `no such identity: /root/.ssh/<lab key filename> ... Permission denied (publickey)`, which reads like a
> broken job path rather than the wrong launch point. Cost twenty minutes to work out once.
>
> **`pnpm run capture:check` is operator-machine-only too, for an unrelated reason.** It imports guidepup,
> which resolves a screen reader at IMPORT time and throws `No available supported screen readers` on
> Linux — so it cannot run on the lab at all, however it is invoked. macOS resolves VoiceOver and the
> import succeeds, which is why the worker-mode check runs from the Mac and talks to the guest over HTTP.

**What this replaces, and why it was worth replacing.** Long lab work was started by typing
`ssh root@<the lab's host> 'pct exec <container id> -- bash -lc "..."'`, which appears NOWHERE in the source tree — so the
way this project's most expensive operations were launched was untested, unversioned and unreviewable. Two
days of it cost: a heredoc mangled through two hops of shell quoting; a bash array that evaporated crossing
`nohup bash -c`, sending four capture shards at `--worker=http://:8765` for 29 minutes while every worker
sat idle; four `pgrep -f X` waiters that matched their own command lines and waited forever; and a job
reported "still running" 28 minutes after it had finished.

`ansible.builtin.command` with `argv:` never invokes a shell, so the quoting class is gone by construction.
`systemd-run` supplies the rest — a durable handle, a real exit code, `journalctl` with rotation, a
`RuntimeMaxSec` ceiling, and mutual exclusion by unit name that holds against the ssh path too, which an
in-process flag could not.

**Why not an HTTP job API on the lab.** It was designed and rejected, for the reason the section below
rejects `/admin/update` on a worker — and with more force, because a route that starts training runs
executes code by design. The conclusion there generalises: *"Ansible subsumes the HTTP route; the reverse is
not true."* Ansible is agentless, so nothing listens on the box that holds the corpus. ADR 0012's "there is
no service between them, deliberately" is satisfied rather than argued around.

**Named jobs, not commands.** `lab-job.yml` holds the catalogue and there is deliberately no `command`
parameter. Callers pass CHOICES: a job name, and for a capture, a worker NAME resolved through the
inventory — which makes a malformed address inexpressible rather than merely rejected, the same shape as
`isValidCaptureId` on the worker. The environment is fixed by `run-job.yml`; nothing from the caller reaches
it, because `A11Y_PYTHON` is read at four sites in this repo and becomes the executed interpreter.

**`tasks/run-job.yml` is `tasks/run-interactive.yml` for Linux**, and deliberately the same shape: fire it,
poll for it to stop, read the result BACK, print what it said, release the handle whether it passed or
failed, assert on the code. Three details were measured on the container and each would otherwise be a bug,
so `lab-job.test.ts` pins them:

- **Poll `SubState`, never `systemctl is-active`.** Under `--remain-after-exit` an exited unit stays
  `active (exited)` for good, so `is-active` returns true forever — a waiter written that way hangs
  indefinitely reporting "still running" for a finished job. That is the original incident reproduced
  inside its own fix, and it happened here before the test existed.
- **`Result` and `ExecMainStatus` are populated WHILE the job runs.** Observed `Result=success
  ExecMainStatus=0` on a job seven minutes from finishing, so they mean nothing until `SubState` leaves
  `running`.
- **`--remain-after-exit`, not `--collect`.** A collected unit is unloaded on exit and takes its exit code
  with it. Verified both ways: `exit 42` leaves `Result=exit-code ExecMainStatus=42`, rather than vanishing.

**The lab must never become a capture worker.** `fleet-env.mjs` read every `ansible_host:` in this file as a
worker at :8765 until 2026-08-21, so adding the lab would have put `http://<the lab's host>:8765` into
`A11Y_WORKERS` and a run would have dispatched cases to a box with no NVDA. The reader is group-aware now,
`inventoryHosts` shares that one implementation rather than carrying a second, and `enrol` splices new
workers into the `a11y_workers` block rather than appending at the end of the file — which would otherwise
land a freshly discovered worker inside `a11y_lab`, where it would be correctly ignored. Provisioned,
updated, never dispatched to. `fleet-discover.test.ts` reads an enrolment back through the reader a run
actually uses, because being in the file is not the same as being a worker.

## Issuing a new operator's credentials

This section is written for the contingency case, not the everyday one: someone other than today's
operator needs to become able to drive this fleet or this lab. ADR 0012's split names **two** credential
domains, deliberately kept apart, and issuance is per-domain rather than "give them access":

- **The fleet SSH key** — a public/private keypair whose public half is baked into every worker's
  `administrators_authorized_keys` at provisioning time (see `roles/worker/tasks/account.yml`). It reaches
  the twelve Windows boxes and nothing else.
- **The lab's key** (named only as `a11y-pve` in this repo's own docs, per ADR 0012 — never by its exact
  filename or the host it reaches, here or anywhere else in a document meant to be shared) — a second,
  separate keypair whose public half is authorized on the Proxmox host alone. It reaches the corpus, the
  trained scorer and the job runner, and nothing on the fleet.

**Why two keys and not one.** A single credential that reached both would put ADR 0012's whole split behind
one secret — lose it, and both domains are gone together; leak it, and both are exposed together. Kept
separate, each domain's blast radius is bounded by what that one key can reach.

**Issuing access, without printing material:**

1. **Generate a new keypair for the new operator** (`ssh-keygen -t ed25519 -C "<their name>@a11ign"`
   run BY THEM, on their own machine — the private half must never exist anywhere but there). They send
   you the PUBLIC half only, over any channel; a public key is not a secret.
2. **For fleet access:** add their public key to `roles/worker/tasks/account.yml`'s
   `administrators_authorized_keys` list (or the equivalent Ansible variable it reads from — check that
   task file, not this README, for the current mechanism) and re-run `provision-role.yml` or
   `provision.yml` across the fleet so every box picks it up. Confirm with `ansible-playbook deploy.yml
   --check` from their machine once they hold the private half.
3. **For lab access:** add their public key to the Proxmox host's authorized-keys for the account this
   repo's docs call `a11y-pve` — done on the host itself, by whoever already holds that access today, not
   scripted here, because a lab-access change is rare enough that automating it would be exercised once and
   then trusted unread. Confirm with a read-only command (`pnpm run lab:status`) before anything that could
   write, per this repo's own habit of proving a channel with the cheapest possible probe first.
4. **Never send a private key over any channel, ever, including to move it between your own machines.** If
   a machine holding either private key is being retired, generate a FRESH keypair for its replacement and
   revoke the old public key from the fleet/host side — do not copy the private file. A copied private key
   is a second machine that can silently lose the "exactly one machine holds both" property ADR 0012 and
   `.agent-org/roles/README.md`'s "Credentials" section both rely on.
5. **Revoking access** is the mirror of step 2 or 3: remove the public key from
   `administrators_authorized_keys` (fleet) or the host's authorized-keys (lab), then re-provision the
   fleet side so the removal actually lands rather than sitting uncommitted.

**What this section deliberately does not do.** It does not name a host, an IP, a filename or a fingerprint
— see `.agent-org/roles/README.md`'s "Credentials are the single point of failure" section for why: this project
treats a credential's existence and its domain as documentable, and its exact reachability material as the
one thing that must survive only on the machine that holds it today.

## Why SSH and not WinRM

WinRM against the `witness` account needs `LimitBlankPasswordUse=0`, and that setting is exactly what
makes the credential-free design safe: it confines a blank-password account to console logon, so the
account that auto-logs-in to the capture desktop cannot be reached over SMB, RDP or password SSH. Turning
it off to gain a management channel trades away the guard it was protecting.

Public-key SSH is unaffected by that policy, and elevation uses `become_method: runas` with
`become_user: SYSTEM`, which needs no password because SYSTEM is a service account. **No password is
stored anywhere in this project**, which was a constraint before it was a feature.

## Why not an `/admin/update` route on the worker instead

It is the option ADR 0001 most naturally suggests, and it was rejected on evidence:

- The worker has **no authentication of any kind** — no tokens, no CORS, `req.url` compared with `===`
  against a handful of literals — it binds all interfaces, and provisioning opens 8765 inbound on
  `-Profile Any`. A mutating route there is unauthenticated remote code execution on twelve boxes.
- An updater must kill the process it lives in, on a box whose scheduled task has **demonstrably** failed
  to resurrect it: `server.mjs` records a worker that exited and was still dead three minutes later with
  `RestartCount 5` configured. That is a remote brick button.
- It could not provision a bare machine, collect logs, or manage power state anyway, so the SSH path would
  still be needed. Ansible subsumes the HTTP route; the reverse is not true.

## The bootstrapping problem, stated rather than discovered later

Ansible needs sshd **and** the operator key on a box before it can do anything — and both are installed
*by* provisioning. Two ways in:

- **Set `A11Y_OPERATOR_KEY` before running `bootstrap-windows-worker.ps1`** and the key is installed at
  bootstrap. Every later operation is unattended.
- **`autounattend.xml` at Windows install time**, which now EXISTS for x64 —
  `../src/provisioning/bare-metal/`. PXE-boot a box and it installs Windows, creates the account, brings
  sshd up and plants your key, with no console visit at all. That is the right answer for a fleet being
  installed from scratch, and it is what the PXE/iVentoy work was heading towards.

Without either, the first touch on each machine is manual (`irm … | iex` at the console) and only runs
2..n are unattended — 6–12 console visits.

## Verification never shares a failure mode with the action

Ansible acts over **SSH**; every playbook verifies over **HTTP**. This is not symmetry for its own sake.
The old advice in this repo was "hash-check both sides", but reading the guest's hash went through
`utmctl exec` too — so when `exec` was broken the check returned *empty* rather than *mismatched*, and
empty reads as a flaky tool rather than a failed deploy. `/health.code` is served on the channel the
worker is actually used on, so it is reachable exactly when it is useful.

`deploy.yml` goes further: a restart that does not move `/health.code` is **escalated to a reboot**, and
only then failed. `Stop-ScheduledTask` + `Start-ScheduledTask` once silently did nothing on two guests,
which served the previous code for another hour. A reboot always picks up pushed files.

## Gotchas that will otherwise cost you an afternoon

- **`administrators_authorized_keys`, not `~/.ssh/authorized_keys`.** `witness` is an Administrator, and
  Windows OpenSSH ignores the per-user file for admin accounts. sshd then reads no key, offers password
  auth, and the blank-password account cannot use it — so it presents as a permission denial that looks
  like a wrong key. The ACL matters too: sshd silently refuses a key file any non-admin can write.
- **`DefaultShell` must be PowerShell.** Windows OpenSSH ships with `cmd.exe`, and `ansible_shell_type:
  powershell` against a cmd shell fails every task with a parse error that points at the YAML. Bootstrap
  sets it now; for a box provisioned before that:

  ```powershell
  New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell `
    -Value "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -PropertyType String -Force
  ```

- **SSH lands in session 0, which cannot drive NVDA.** guidepup reports that as `nvda.start failed: NVDA
  is not supported`, which reads like a broken install and is not one. Anything touching the screen reader
  goes through the `a11ysrv` scheduled task, whose principal is `Interactive`.
- **`win_shell` is a free-form module**, so Ansible parses your PowerShell as module arguments before it
  reaches the box. A here-string (`@' … '@`) reads as unbalanced quotes and fails with "failed at
  splitting arguments". Use `ansible.windows.win_powershell` with a `script:` parameter — `ssh-key.yml`
  does, and says why.
- **A box that is off stays in the inventory.** `any_errors_fatal = false` means the rest of the fleet
  still gets the play and the recap names the one that did not answer. Deleting a machine to make a run go
  green is how it stops being maintained.
- **Set a UTF-8 locale, or `ansible-playbook` refuses to start.** On the control container it dies with
  `ERROR: Ansible could not initialize the preferred locale: unsupported locale setting` — before a single
  task, so it reads like a broken install rather than a missing environment variable. `LANG` is `C` there,
  both through `pct exec` and over a direct SSH session, so it has to be given explicitly:

  ```bash
  ssh root@<control>                       # NOT `pct exec` on the Proxmox host: see below
  cd control/ansible
  LC_ALL=C.UTF-8 LANG=C.UTF-8 ansible-playbook deploy.yml
  ```

- **Reach a container DIRECTLY over SSH, not through `pct exec` on the Proxmox host.** Both containers have
  their own IP and their own sshd, and they are in `inventory.yml` — both `a11y_control` and `a11y_lab`
  are DHCP, so confirm the address there rather than trust it. The `pct exec` route is a second hop
  and therefore a second layer of shell quoting for every command to survive, which is where a heredoc came
  apart and where a bash array evaporated crossing `nohup bash -c`. It also carries a thinner environment,
  which is how the locale failure above was first met.

- **`pnpm run gate:isolation` cannot complete on the Linux control plane, so neither can `release:gate`.**
  Two of six packages fail there for platform reasons rather than defects: `nvda-worker` says so honestly
  ("this machine has no screen reader, so guidepup refuses to import … Run the gate on macOS or Windows"),
  but `worker-fleet` fails with a bare `AssertionError` because host capacity is read from `vm_stat`, which
  is macOS-only. Since `gate:isolation` is the FIRST leg of `release:gate`, its failure stops the chain and
  the model-quality gates behind it never run. Until that check skips as honestly as its neighbour, run
  `gate:isolation` on a Mac and the remaining legs on the lab, which is where the Python venv lives.
- **An ad-hoc `-a`/`-e` value that starts with `\a` gets silently corrupted.** Ansible's own `k=v` splitter
  for ad-hoc `-a`/`-e` arguments reads a leading `\a` as a Python-style escape (bell, `chr(7)`), not a
  literal backslash-a — a Windows path like `\administrators_authorized_keys` or `...\a11y-witness` becomes
  `\x07dministrators_authorized_keys` or `...\x0711y-witness`, with no error. This is why every path in
  this repo's own Ansible usage lives in playbook YAML (`packages/control/ansible/*.yml`), never passed
  via the ad-hoc CLI: paths live in YAML, which the `k=v` splitter never touches.
