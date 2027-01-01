## Before a push: `pnpm run check --changed`

```bash
pnpm run check --changed                                        # about a minute for a small change
atomaut budget run --name=control-check -- pnpm run check       # everything, about 15 minutes
```

It is what CI runs (`ci.yml` calls the same script), laid into the core at `CORE_REF`. `pnpm test` and `pnpm run typecheck` read `scripts/` only, never `src/`: neither is enough.

`--changed` runs types and lint over the whole package, the root's tests, every changed test file first, then the tests that import a changed module or name a changed file, and the tests that list a directory (a module that lists one and is no test is added only when a file that is not `.ts` changed or any file was added or deleted). **It does not run** the other tests, nor a slow test file (`scripts/check/slow-tests.ts`) that the change only reaches (unless it edits a `*.fixture.ts` in that test's folder): that one is printed as `NOT RUN`, with its command. It cannot see what a moved layer (`deploy-pins.json`) or `CORE_REF` changes in the code that is installed, so run everything after moving either.

CI runs the package's tests in shards, one runner each. `pnpm run check --part=suite --shard=<i>/<n>` runs one of them (the matrix of `suite` in `ci.yml` holds `n`), and a new test file that takes over 35 s in CI goes in `scripts/check/slow-tests.ts`, whose seconds share the files out.

**Never judge a test by `node --test`.** CI's runner is rstest, where `node:test` is `@a11ign/toolchain`'s shim: `t.mock`, `t.after` and `t.test` are not there. Lint refuses what the shim lacks, and the changed test files run on the same runner as CI.

## Working on a Mac (the usual case)

> **THE LOCAL UTM WORKER VMs ARE DEPRECATED. Capture on the bare-metal fleet.** Every box
> `inventory.yml` lists (`a11y-worker-2` upward; `-1` is retired and its number is never reused.
> [`-10` rejoined 2026-09-09 →](docs/operational-lessons.md#a11y-worker-10-withdrawn-2026-09-07-rejoined-2026-09-09)) serves
> `/health` without a laptop in the path, and `pnpm run fleet:status` is the one command that says
> so. Deploy with **`pnpm run fleet:deploy`**, never `worker:deploy` — that one is `utmctl file push` to a
> VM UUID and cannot reach a physical box.
>
> [Why this note exists, and what "kept" means below →](docs/operational-lessons.md#why-the-deprecation-note-exists-and-what-kept-means)

Everything except capture runs natively. Capture needs a Windows worker. The fleet is the answer;
`docs/getting-started.md` and `docs/local-worker-vm.md` describe the deprecated local VM.

```bash
pnpm run worker:ctl -- up        # start/resume the VM, wait for /health
pnpm run worker:ctl -- status    # state, host cost, health
pnpm run worker:ctl -- pause     # see below: UTM cannot actually suspend these guests
pnpm run witness -- https://example.com --task "..."   # no A11Y_WORKER needed
```

With no `A11Y_WORKER` set the run finds the local VM, starts it, and **puts it back as it
found it** — so a VM you started yourself is left running. `--after stop|pause|leave`
overrides. `--no-axe` skips the optional rule layer; `--axe-results file.json` imports one you
already ran.

**Changing any worker file means deploying to the guests. One command — but WHICH command depends on
what the worker is.**

```bash
pnpm run worker:deploy                     # UTM VMs on this Mac only — utmctl file push, keyed on a VM UUID
pnpm run worker:deploy -- --vm=a11y-worker-2
pnpm run worker:code                       # each worker's /health.code vs this checkout — works for both
```

`worker:deploy` **cannot reach a bare-metal worker**: it is `utmctl file push` plus a `utmctl` reboot, it
takes a VM UUID rather than a host, and it fails immediately off macOS. Physical boxes are git-cloned
rather than file-pushed, so they deploy by pulling:

```bash
pnpm install --frozen-lockfile         # a checkout installs BEFORE any write play, and again after a pull that moves control
pnpm run fleet:deploy                  # pull + install + restart + PROVE it (bare metal)
pnpm run fleet:provision               # the ROLE: NVDA, the Edge pin, policies, and the provision stamp
pnpm run fleet:provision -- --serial=0 # all boxes at once, rather than one at a time
eval "$(pnpm run --silent fleet:env)"                                # A11Y_WORKERS from inventory.yml
pnpm run fleet:status                                                # what every box is doing, right now
```

`pnpm run fleet:status` exits **1** when no box answers and **3** when the boxes that answered are split on Edge, NVDA, the Windows build or the worker code (`/health.code`, the hash `fleet:deploy` reads back), or the Edge updater is not held on one (`fleet BUILD SPLIT` / `fleet Edge updater NOT HELD`, naming the boxes and values), or **any box differs from `deploy-pins.json`** (`fleet OFF THE MANIFEST`, naming the box, the field, what it has and what the manifest wants; `--json` carries `drift`): exit 3 means captures stop until every box is on the manifest, and `fleet:converge` reads it as failed. `deploy-pins.json` is the one place the fleet's Windows build, Edge, NVDA and Node are written (A11-205); the worker role derives its Edge and Node installs from it, and no version is restated elsewhere.

The write plays import the two layers control declares as dependencies (ADR 0045), which a checkout holds only after
`pnpm install`. A checkout that was never installed fails the write plays with `ERR_MODULE_NOT_FOUND: @a11ign/screenreader-fleet`:
the cause is the missing install, not the import.

`fleet:provision --serial=0` (all at once) is right here because `provisionRevision` is a MUST_MATCH cache key — a canary box IS the failure mode. [Why →](docs/operational-lessons.md#fleetprovision---serial0-and-the-sre-workbook)

`fleet:deploy`/`fleet:provision` REFUSE a worker that is capturing (a HARD fail, `-e a11y_force_deploy=true` overrides) — `recover.yml`/`restart.yml` are exempt, since they act on a worker that is busy AND wedged, but only against **one named worker** (`target=<worker>`/`-l <worker>`, required since #1829 — omitting it used to reach the whole fleet, including a box a different session is mid-capture on). **A play over the whole fleet also refuses while the same play is running** (A11-901, exit 2, `REFUSING <play>:`), while deploys of different boxes run side by side and are kept apart by their boxes' leases (A11-1094, `--wait <minutes>`, [`docs/fleet-jobs.md`](docs/fleet-jobs.md#deploys-side-by-side-a11-1094)), and **exit 7** means the run was interrupted: its unit was stopped or replaced, or it ended without a `PLAY RECAP`, so a box may be mid-reboot and the same command is run again. `fleet:status` surfaces a **degraded** guest: the fault that produces zero failures because the worker's own retry absorbs every recovery. [Why the hard fail →](docs/operational-lessons.md#fleetdeployfleetprovision-refuse-a-capturing-worker)

**Nothing on a fleet box upgrades by itself (A11-205).** `ansible/roles/worker/tasks/freeze.yml` holds every lever that stops a self-updater: Windows Update (`NoAutoUpdate`, the server redirect, the held target release, the driver exclusion, `wuauserv`/`UsoSvc`/`WaaSMedicSvc` at `Start=4`, the Update Orchestrator, Medic and Store scan tasks disabled), the Edge updater (services off, tasks **unregistered**, binaries renamed to `*.a11y-frozen`, one outbound block rule per binary), NVDA's own update checks, the Store and Defender's signature updates. It runs on every `fleet:provision`, daily from the control plane (`fleet:freeze-schedule` installs `a11y-fleet-freeze-daily.timer`, which fires hourly until every working box is frozen that day; `fleet:freeze` runs it now), and in the `always:` of `patch.yml`. It installs nothing and may run on a capturing box. The daily run and `fleet:freeze` then run `roles/worker/tasks/copilot.yml` too (A11-604): its levers do not move `provisionRevision`, so a box that was off reads converged and only this run evicts the Copilot apps from it; an app it removed is a put-back in the record, which passes, and a failed eviction counts the box as not frozen. `pnpm run fleet:freeze-proof -- --limit=<one box>` shows from the box that each lever holds: services refuse to start, a Windows Update search finds no server, the updater's `/ua` run is refused by the firewall, and no build, hotfix, Edge or Store package moves. The 15-minute Edge guard only REPORTS.

**Upgrades are one deliberate whole-fleet run (A11-205, [`docs/adr/0001`](docs/adr/0001-the-fleet-is-frozen-between-deliberate-upgrades.md)).** The chairman edits `deploy-pins.json` in a pull request (the owner may edit the worker-code pins under the gate in ADR 0001's 2026-12-17 amendment), merges it, and runs `pnpm run fleet:patch` (the plan: nothing changes) and then `pnpm run fleet:patch -- --apply`. That asks the upgrade's gates first (`patch.yml --preflight`: busy, silent or above-the-manifest boxes refuse before any code moves), then runs `deploy.yml`, then `patch.yml`, one box first and then the rest together if every box is on the manifest's Windows build, otherwise one at a time (lift the Windows freeze, bring Windows to the manifest's build and exactly its update, restart, install the manifest's Node, NVDA and Edge, freeze again in `always:`), then reads EVERY box against the manifest, and stops at the first failure, naming the box. A box above the manifest is refused and never rolled back. There is no patch window, no `--scheduled`, and no "converge forward to the newest": the manifest says which build the fleet is on. `fleet:watch` files the mixed-build incident but never starts an upgrade.

`pnpm run fleet:drift` reads every box's Windows build, Edge, NVDA, worker code and display (`Display`, from `worker_display_mode`) against the manifest and exits **3** on any difference (**4** when no box answered, which the hourly unit excuses, not 1, which Node returns for a script it cannot load; a box that does not answer is unread, not a difference). `fleet:freeze-schedule` installs two control-plane timers: `a11y-fleet-drift.timer` (hourly, read-only, `--record` writes `runs/fleet-drift.json`, which `fleet:watch` mirrors for the chairman's announcement channel; it skips parked boxes, marks what an owned trial changed as `trial` and not drift, and fails on drift 2 h old, A11-835, `ansible/README.md`) and `a11y-fleet-freeze-daily.timer` (re-applies the freeze and the Copilot eviction once a day to each working box, waking the ones that are off; fails at once for a lever that did not hold, and from 20:00 UTC for a box not frozen that day, A11-835, `ansible/README.md`). A box that differs is out of capture: `lab:job` reads the workers it needs just before it dispatches and leaves a drifting one out of a whole-fleet pool (a job that names one is refused).

`pnpm run fleet:auto-off` reports, per worker, `off` or `keep` and why -- report-only until `--apply` is
passed, and even then only for a worker its own pure decision names. It is the timer half of #2656: an
idle-five-minutes worker powers itself off through `sleep.yml`, reused rather than reimplemented, but only one with a
wake proof under a week old from `fleet:wake` (#3227; every other worker is `keep wake-unproven`, named in the report), and the
`auto-off-schedule.yml` playbook installs its timer LIVE, and the unit passes `--apply` (a unit without it is a
report on a clock; the installed copy is the program, so read `systemctl list-timers` on the control host, #2784).

A multi-round SAME-BUILD sequence (every round must land on one worker build, e.g. #781) needs its own hold BETWEEN captures, when no worker is actually `busy` and the check above says nothing. Write **`Fleet-hold-until: <ISO-8601 UTC timestamp, with seconds>`** in the row's body (an OPEN row carrying `fleet-gated`) and `fleet:deploy`/`fleet:provision` refuse until that time passes or the row closes — self-clearing either way, unlike the row-comment sentence that lost #1767's and #1768's baselines to ordinary merge cadence. **Name your own workers to hold only them** — append a comma-separated list, e.g. `Fleet-hold-until: 2026-09-27T22:00:00Z a11y-worker-2,a11y-worker-3` — and a deploy/provision whose own `--limit` never touches a named worker proceeds; naming none holds the whole fleet, unchanged (ceo, #928 point 2, #2736). `--allow-hold=<row>` overrides, one row at a time, repeatable, and refuses a number that names a row not currently holding anything. [#1839 →](https://github.com/a11ign/a11ign/issues/1839)

**The agents host's `fleet` CLI** (`~/.local/bin/fleet`, over `~/.atomaut/fleet-cli`, a link to the version folder of control in use) is installed by `ansible/fleet-cli-agents-install.yml` (A11-734), not by hand. It updates itself (A11-839, A11-1068): every 5 minutes `a11ign-fleet-cli-follow.timer` runs that play when `main` is ahead of it, while jobs run too, since a command keeps the version it started with ([`docs/control-copies.md`](docs/control-copies.md)). The job service's copy moves the same way, on the control machine, every 5 minutes: its service stops sending captures, keeps the ones under way and resumes the same jobs on the new version (a service from before A11-1068 is moved only when no job is queued or running). A copy of control that is more than 24 h behind `main`, here or on the control machine, is in `boxAlerts` of `fleet status --json`. To move this one sooner: `ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/fleet-cli-agents-install.yml`.

**The agents host's `foresay-server` command** (`~/.local/bin/foresay-server`, what a worker asks the compute server with) is `ansible/compute/files/foresay-server.sh`, installed by `ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/foresay-server-install.yml` on that host (A11-1228); no timer follows `main`, so run it again after a change to the script merges.

**Long lab work runs through Ansible, not through a shell.** Training, dataset builds, abstention sweeps and
real-page captures are named jobs, dispatched with fixed argv and supervised by systemd:

```bash
pnpm run lab:job -- -e job=train                 # the catalogue is in ansible/lab-job.yml
pnpm run lab:job -- -e job=capture-real-pages -e worker=a11y-worker-2 -e role=training -e shard=0/4
pnpm run lab:status                              # every a11y-job-* unit and its state
pnpm run lab:status -e job=train                 # systemd's view + the journal + the run's own progress file
pnpm run lab:stop -e job=capture                 # end one deliberately; reports what it discards first
pnpm run fleet:stop -e unit=a11y-fleet-deploy    # end one hung FLEET play, by the exact unit a refusal prints (A11-1248)
```

`lab:stop` exists because the unit name is the lock, so `lab:job` REFUSES a second job of that name — and
until 2026-08-22 the only way to end one was `systemctl stop` over ssh, which is the exact hole ADR 0013
was written to close. It refuses a unit that is not running and names the state it found instead, because
"it was already finished" and "I stopped your job" are different outcomes.

Three systemd-polling rules, pinned by `lab-job.test.ts`: exit on a positive verdict never a marker's absence; prove a waiter's condition can be true before backgrounding it; poll `SubState` until it LEAVES `running`, never `is-active`. [Incidents →](docs/operational-lessons.md#three-systemd-polling-facts-and-the-pct-exec-history)

**`fleet:stop` is the fleet's equivalent** (A11-1248, `ansible/fleet-stop.yml`). It takes one exact unit of a play, `a11y-fleet-<play>` or `a11y-fleet-deploy-<run id>`, refuses a
service of the same prefix and a unit that is not in progress, prints what it is about to stop, reads the state back after, and touches no lease, lock or trial record. A box may be left mid-reboot, so run the play again.

**A job of a given name is refused, not killed, while one is running.** The unit name is the lock and it
holds against the ssh path too, which an in-process flag could not.

`ansible/README.md` is the map: why SSH and not WinRM (the blank-password guard),
why not an `/admin/update` route (the worker has no auth and binds all interfaces), and the two Windows
gotchas that otherwise cost an afternoon — `administrators_authorized_keys` and OpenSSH's `DefaultShell`.
The fleet is defined **once**, in `inventory.yml`.

Fetching a file FROM a Windows OpenSSH guest (copy-provisioning) takes `scp -O`: the default SFTP `scp` silently truncates it to 204800 bytes and exits 0. Push is unaffected. [Why →](docs/operational-lessons.md#a-default-scp-fetch-from-a-windows-openssh-guest-is-cut-to-204800-bytes-without-a-word-2770-found-on-2763)

A new bare-metal box needs no console visit — PXE + `autounattend.xml` plants the account and key. Deploy pushes every hashed file (defined once in `packages/nvda-worker/src/worker-files.mjs`) and reboots each guest, since `utmctl exec` cannot be trusted to restart the worker. Roll back by checking out the ref and redeploying — git is the source of truth. `worker:deploy` refuses a `CAPTURE_PROTOCOL_VERSION` change without `--allow-protocol-change` (it invalidates the whole cache). [Full detail →](docs/operational-lessons.md#a-new-box-needs-no-console-visit-and-the-protocol-version-trap)

Five more `utmctl`/local-VM quirks that have each cost real time — do not restart with `utmctl exec` and believe it, verify through `/health` not `exec`, this shell is zsh (no scalar word-splitting), `utmctl` needs the UTM app running, and `utmctl exec`/SSH land in session 0 and cannot run a capture. [Full detail →](docs/local-worker-vm.md#five-utmctl-quirks-moved-from-claudemd-458).

A correct value read from the wrong place, or a stale value read as current, cost six wrong diagnoses in one day. Ask the authoritative source and let it tell you what it is bounded to. [Full table →](docs/operational-lessons.md#the-diagnostics-lied-to-me-six-times-in-one-day-and-never-once-by-being-wrong)
