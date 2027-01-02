# control-workspace

## 0.46.0

### Minor Changes

- a7ca8c0: The compute server takes a pass's copies by what the pass is for: `foresay-server submit ... --first "<why>"` and a full pass (and an exam that makes its copies with the server's command) go ahead of what waits, a repeat of the same commit and pages comes last, and nothing that runs is stopped. `foresay-server status` says for each pass under way its order, how many copies run and wait, and when it should end, also for a pass started by hand on the server, which is listed while its process lives (A11-1295).

## 0.45.5

### Patch Changes

- 4ac6ed5: The compute server's gate takes `--also <set>` beside `submit ... --full <why>` (A11-1294), so a full pass of Foresay can read a set such as `wide-set-1` beside the others. It takes effect once `compute-server.yml` is played.

## 0.45.4

### Patch Changes

- d38b4c6: `fleet capture submit` refuses a job whose pages this host serves while the host is losing network connections (20 new connections to github.com:443, one failed or 1 s or more), as `capture_fleet.py` does (A11-1241).

## 0.45.3

### Patch Changes

- 1ffdc2d: `compute-server.yml` clones Foresay and fetches the Containerfile of a copy from `a11ign/foresay`, and repoints a clone of another address that is on the server already (A11-1270).

## 0.45.2

### Patch Changes

- f821d69: The compute server keeps the image its copies run from: `compute-server.yml` builds it with the host's network, from a checked Containerfile in a folder only root writes, and pins it; `foresay-loop` begins no pass without it. Root runs nothing from foresay's home any more (A11-1266).

## 0.45.1

### Patch Changes

- a6e6c19: `pnpm run fleet:stop -e unit=<unit>` stops one hung fleet play. `fleet status` lists a failed gate heartbeat in `boxAlerts`. `check --changed` runs the tests that list a directory on every edit of a `.ts` file.

## 0.45.0

### Minor Changes

- 5cfc856: The compute server removes what no comparison reads of Foresay's old passes (A11-1239). The scratch of a pass's scoring goes one hour after the pass ended. Raw readings stay for the newest three full passes, every full pass of the last 48 hours, every other pass of the last 24, and each pass that one under way names with `--before`; with less than 60 GB free the run before a pass takes both ages down to one hour, oldest first. Tables, misses and logs stay. An unfinished reading older than 24 hours goes. A pass under way, or with a `keep` file, is left whole.
  
  - `ansible/compute-tidy.yml` lists what would go, by kind, and changes nothing; with `-e foresay_tidy=remove` it removes, and from then on each pass removes before it begins and a daily timer too.
  - No pass begins with less than 30 GB free, and `status` says so. A `--before` naming a removed pass is refused: "its readings were removed on <date>".
  - New asks `keep <name> <why>` and `release <name>`.

## 0.44.5

### Patch Changes

- 5d157a8: The compute server's processor, memory, disk, heat and passes are in Grafana beside the two board servers (the page `The servers`): the gate answers `figures`, and a timer on the agents host sends them every 30 seconds (A11-1261).

## 0.44.4

### Patch Changes

- 52ac1d3: Three captures in a row that fail with `page-never-drew` or `page-not-read` no longer take a box out of a job unless other boxes captured those pages (A11-1255). `fleet:drift --record` asks no box and exits 2 where the lease ledger cannot be written. A hand `fleet:drift` with `A11Y_WORKERS` takes each box's inventory name and leaves parked boxes out; where this host has no inventory it asks the control plane for one. `reset-checkout.yml` always moves a box's `main`, whatever `a11y_git_ref` says.

## 0.44.3

### Patch Changes

- bc8ad83: The control machine's follower no longer moves the checkout under a run that has passed the checkout step, and returns it to `main` after a deploy from a branch has ended (A11-1246).

## 0.44.2

### Patch Changes

- 6c0268a: The control machine holds no development tools beside the fleet key (A11-1247): the layer repair installs with `--prod --ignore-scripts`, the fleet layer no longer brings `@a11ign/toolchain`, four playbooks read and write inside their own checkout, and `reset-checkout.yml` refuses to point the control machine's checkout at another repository.

## 0.44.1

### Patch Changes

- 652d0d3: The compute server's gate takes `recording <pass> <page> [<browser version>] [--large]` (A11-1228): one page's recording and records of a finished pass as a `.tar.gz` that can be replayed, its size said first and over 256 MiB only with `--large`. The `foresay-server` command that asks it is now in this repository, with the play that installs it on the agents host.

## 0.44.0

### Minor Changes

- 90a5b14: A pass of Foresay on the compute server holds its pages' own clock, so its words do not change with the server's load.

## 0.43.1

### Patch Changes

- c477ddf: `fleet lease list --json` no longer calls a box `out: unreachable` when the idle power-off switched it off under the sweep, or when it was woken since that sweep, and the trial waits count it the same way (A11-1217).

## 0.43.0

### Minor Changes

- 1bf3960: The compute server reads several passes of Foresay side by side: each has a home of its own, and the cluster's queue says how many pages are read at once.

## 0.42.2

### Patch Changes

- 4ea8bdd: A pass handed to the compute server holds each copy of Foresay to 3072 MiB, so that the largest page fits.

## 0.42.1

### Patch Changes

- bf02c24: **A pass handed to the compute server starts its copies.** Node is in foresay's home, which is all that a copy's container sees of the server.

## 0.42.0

### Minor Changes

- f5e8003: Another computer can hand passes of Foresay to the compute server through a key that can do nothing else.

## 0.41.0

### Minor Changes

- 9a1fe86: **The compute server can run a full pass of Foresay.** The playbook installs what a pass needs, builds the image its copies run in, and adds the command `foresay-loop`.

## 0.40.3

### Patch Changes

- 5652f63: Putting a trial on a box or taking it off runs from the commit the control machine is on, so a merge into `control` between its two plays no longer leaves a box half put back, and a copy with no changes of its own needs no branch (A11-1154). A put-back that stops names each box, what is still on it and the command that finishes it.

## 0.40.2

### Patch Changes

- 1150047: A `fleet:deploy` of named boxes is no longer refused for a box it does not name, and neither the refusal nor `fleet:status` tells anybody to wake a parked box (A11-1175).

## 0.40.1

### Patch Changes

- 010f5ef: A `browser-crashed` line in Grafana also says the faulting module, its version, the offset and the exception code from Edge's crash dump (`module=... module_version=... offset=... exception=...`), and the "Latest errors" panel shows them. A worker that does not send them reads `unknown`.

## 0.40.0

### Minor Changes

- 377b07d: The compute server's playbook sets up two queues that share the server, and a login that may run Foresay's copies and nothing else.

### Patch Changes

- 6aba1ba: A box put back by `fleet:own-nvda --put-back`, or by the program that ends an idle trial, is given to waiting jobs at once: the drift record is read again after the lease is let go. A `ready` job with fewer free boxes than passes now waits (and wakes sleeping boxes) instead of failing, and `fleet job status` says why each box is left out when no box is known to come free (A11-1166).

## 0.39.2

### Patch Changes

- 79ed0b1: Provisioning reads the wake-proof ledger from control's own checkout, so a box `fleet:wake` has proved is reported `PROVEN` again. A read that fails says `wake-armed, proof UNREAD` with the reason instead of `UNPROVEN`.

## 0.39.1

### Patch Changes

- a4a063b: A deploy or trial of named boxes wakes the ones that are off, through the control plane, and a deploy stopped by SIGTERM or SIGINT gives its lease back. `fleet:wake` takes a leading `--` and, where there is no inventory, runs on the control plane.

## 0.39.0

### Minor Changes

- 5bde1ad: A playbook sets up the compute server: K3s, Kueue installed to queue the work, a firewall, and a memory limit that costs a page its tab and not its whole copy.

## 0.38.1

### Patch Changes

- f64bd34: The worker role's Edge policy sets `UserFeedbackAllowed`=0, so Edge no longer says "Send feedback button removed from toolbar" into a capture on a new profile. It reaches a box by `fleet:provision`, not by a worker deploy. It changes `provisionRevision`: provision the whole fleet (`--serial=0`), and expect a recapture (A11-1046).

## 0.38.0

### Minor Changes

- e8a9138: The fleet's pins move to `@a11ign/screenreader-worker` 0.46.0, the core that takes it, and the build of our NVDA it reads with. A capture that names no reader is counted as read by our NVDA.

## 0.37.1

### Patch Changes

- 5837077: When a queued job has no box it can use and a trial box stands idle, `fleet job status` names the box and who holds it, `fleet status` shows its idle minutes beside the waiting jobs, and the figure `a11y_fleet_trial_idle_minutes_while_job_waits` is on The boxes dashboard. The box's holder has a notice with the command that puts it back (`fleet trial notices`, and among the answers of `fleet trial wait`). A notice ends nothing (A11-1159).

## 0.37.0

### Minor Changes

- 211dd30: `fleet:deploy` and provisioning install the pinned build of our NVDA on every box, and a deploy fails on a box without it. `fleet:own-nvda -- --put-back` and `--off` put that build back instead of leaving the box without one. `fleet:own-nvda -- --fetch-pinned` puts the pinned build on the control machine.

## 0.36.1

### Patch Changes

- efd87df: A capture job that asks for a number of boxes wakes sleeping ones when too few are on. It waited beside them before: auto-off powers an idle box down after five minutes, and a count took only boxes that were on.

## 0.36.0

### Minor Changes

- 7785f31: `fleet capture submit` refuses what cannot work before it makes a job (A11-1160): a `--body-json` field that the job's worker release does not take, named with the version, and a page that answers 400 or above or does not answer within 5 s, named with its status. `--allow-unreachable` submits such a page anyway. A worker release that gives no list of its fields is said to be unknown, and the job goes on.

## 0.35.3

### Patch Changes

- 213800d: A frozen Edge is its own error in Grafana: an `edge-frozen` line names the box, the job and the reader, and the failed capture adds no second line.

## 0.35.2

### Patch Changes

- 8849cd0: A `browser-crashed` line in Grafana says the exit code and the moment (`exit=... during=...`) and names the job under way, and `fleet:logs` brings back what Windows recorded of an Edge crash.

## 0.35.1

### Patch Changes

- 4d4e2a8: The figures the fleet sends each minute take about 2 seconds to read again, not 20. The search for failed updates named its units by a pattern, for which `journalctl` reads every unit name in the journal; it now asks for the lines of `ansible-playbook` and picks the update units itself.

## 0.35.0

### Minor Changes

- fcbc2d9: `fleet:own-nvda` puts a trial worker and our NVDA on named boxes with one command and puts them back with one (`--put-back`) (A11-1134). A build is named by its run id (`--own-nvda-run`) and fetched when the control machine does not hold it. Every gate of both plays is asked before a box is changed, and parked boxes outside `--limit` need no `--allow-offline`.

## 0.34.0

### Minor Changes

- b6b3d9a: `fleet capture submit --same-box-as <job>` puts each page and pass on the box that read it in that job, without holding every box at once. `--all-at-once` now takes its reason as text and is refused without one (A11-1119).

## 0.33.4

### Patch Changes

- 722789b: A capture whose page never answered (`page-never-answered`: its renderer crashed while it loaded, or gave no reply) no longer counts against its box unless another box of the job captured the same page.

## 0.33.3

### Patch Changes

- c7d6ea0: A box that the idle power-off switched off is shown as `asleep` in Grafana and gets no `box-unreachable` line, also when the sweep found it silent or while it is still being switched off. The power-off now writes each box's stamp before it lets the box's lease go.

## 0.33.2

### Patch Changes

- e3b3fcd: A waiting job holds up only the boxes it can use (A11-1114). A job for one of any boxes no longer holds the head of the line, each waiting job's place says which boxes it cannot use and is kept right while it waits, and `fleet job status` names as "waiting on" only what is in the way of the job's boxes.

## 0.33.1

### Patch Changes

- 75b0257: A box that the idle power-off switched off, and that has not failed a wake since, is shown as `asleep` in `fleet:status`, `fleet status` and Grafana, holds no fleet write, and a write play that would reach it is refused with the `fleet:wake` command.

## 0.33.0

### Minor Changes

- 9b1fce2: Deploys of different boxes now run side by side, kept apart by their boxes' leases, each in a unit of its own. A deploy of named boxes, a put-back included, leases its boxes and is refused at once when one is held, or waits with `--wait <minutes>`; `--lease=<id>` runs it under a lease the caller holds. A whole-fleet deploy, provision, patch and recover still run alone. `pnpm run fleet:own-nvda` puts our NVDA on named boxes for a ticket, or takes it off, and records it; the playbook is no longer run by hand.

## 0.32.8

### Patch Changes

- 6591d99: The boxes' free memory is a figure in Grafana (`a11y_fleet_box_memory_free_bytes`, "Free memory by box"), and a `memory-low` line names the running job, its reader and the largest program.

## 0.32.7

### Patch Changes

- cb98e78: An idle trial box whose holder was told and did not answer in 10 minutes is now put back to production, one box at a time, by a program on the agents host that `ansible/fleet-trial-ends-schedule.yml` installs (A11-1092). The fleet figures and The boxes dashboard show how long each trial box has been idle and how many tickets wait.

## 0.32.6

### Patch Changes

- 2b22b21: The records that fleet deploys share now cope with several deploys at once (nothing runs side by side yet): the fleet lock holds one claim per run, a write of the trial records lands only on the text it was worked out from, auto-off and the checkout follow count a deploy unit of any run id, and `--record-put-back` may stand beside `--limit=<boxes>`. With more than one finished put-back held, `--record-put-back` without `--limit` refuses and prints the command for each.

## 0.32.5

### Patch Changes

- 120d2c6: A ticket that waits for a box can now be registered on the control machine (`fleet trial wait`), and the holder of an idle trial box is named as the one to ask, with the exact command to keep the box (`fleet trial keep`) (A11-1092). `fleet status` and `fleet:status` say on each idle trial box's `TRIAL` line how long it has been idle, who waits and how the question stands, and `fleet trial idle` lists them with 30 days of history. Nothing ends a trial yet: that is the ticket's second step.

## 0.32.4

### Patch Changes

- 306d166: `fleet lease list --json` also says of each box whether it is out, and why, and whose trial it is on (`boxes`). When a record cannot be read, `boxes` is null and `boxesUnread` says why.

## 0.32.3

### Patch Changes

- 0f9857c: Grafana's **The boxes** shows how far behind `main` each copy of control is, and why (A11-1068, step 3 of 3): `a11y_fleet_copy_behind_minutes{copy}` and `a11y_fleet_copy_waits{copy,reason}`, one tile per copy, red after 30 minutes. `/root/control`'s follow now fetches `main` while a play runs, so its minutes stay true; its tree still waits for the play. The updaters' state files gain `waiting` and `moving`.

## 0.32.2

### Patch Changes

- 7a01bca: A capture that fails with `focus-walk-deadline`, `page-not-calmed`, `browse-mode-not-proven` or `page-typed-into` counts against its box only when another box of the same job captured the page (A11-1071). The job service gives one capture 820 s and its unit stops within 880 s.

## 0.32.1

### Patch Changes

- 0d8294a: A dropped ssh no longer ends a deploy's follow: the read is asked again. `fleet:deploy -- --record-put-back` records a finished put-back without deploying again, so its boxes stop being listed as `TRIAL` (A11-1072).

## 0.32.0

### Minor Changes

- 9aa1fe1: The job service moves to a new version of control while jobs run (A11-1068, step 2 of 3). `fleet-jobs-install.yml` builds each version in a folder of its own, asks it with `service.ts --check` whether it reads every unfinished job, switches the `/root/fleet-jobs` link and restarts the service, going back if it does not come up. The stopping service keeps every unfinished job's lease while its captures end, and the new one resumes the same jobs. The updater runs every 5 minutes. It waits for no job, except to move a service that does not yet say it drains: the first move happens when no job is queued or running.

## 0.31.20

### Patch Changes

- 3fa30c3: The agents host's `fleet` command moves to `main` while fleet jobs run (A11-1068). Each version is installed in a folder of its own and one link is switched to it, so a command that is running keeps the version it started with; old versions go 25 hours after they were replaced. The job service's copy still waits for a gap.

## 0.31.19

### Patch Changes

- c4091c5: `fleet job list` says on stderr when boxes are idle while jobs wait, and why; `--json` on stdout is unchanged. The control plane also refuses an `allAtOnce` that is not `true`, or that stands beside `ready`.

## 0.31.18

### Patch Changes

- 64305f1: A page job that names two or more boxes, or asks for a count of two or more, starts as soon as one is free and takes the others as they come free (A11-1065). `--all-at-once` keeps the old rule. `fleet capture submit` now says whether the job is running or queued, on how many boxes, and what it waits for.

## 0.31.17

### Patch Changes

- 38b1ab5: The fleet's boxes are shown in Grafana (A11-1061): each box's state, jobs running and waiting, captures and capture time by reader, boxes idle while jobs wait, and one log line for every box error. A user timer on the agents host sends them (`ansible/fleet-figures-schedule.yml`, installed by a person), and the dashboard is `grafana/the-boxes.json`.

## 0.31.16

### Patch Changes

- 7befd85: A deploy fails, naming both builds, when the worker release it put on a box would refuse the build of our NVDA there, and `own-nvda.yml` refuses to install such a build unless `-e own_nvda_pin` names it (A11-1060).

## 0.31.15

### Patch Changes

- 9ea86ef: `ansible/own-nvda.yml` no longer leaves half an install when another process holds a file of our NVDA or works in its folder (A11-1022). It looks for both before it deletes anything, reboots that box (one box at a time, and not one that has become busy), and fails if one is still held, naming the files and any holder it can see.

## 0.31.14

### Patch Changes

- 22c268d: A page whose sweeps NVDA all answered "none" for (`structure-sweeps-skipped`, every stop `exhausted`) now fails alone, and no longer counts against its box (A11-1019).

## 0.31.13

### Patch Changes

- aa65c93: An idle box no longer turns its display off, which had the next page hidden and failed a capture by our NVDA with `own-nvda-no-document`. `a11y_power_timeouts` sets `monitor-timeout-ac` (default never), the new `fleet:display` reads or (with `--apply`) sets it and wakes the display, and `fleet facts show` has a `display off after` column (A11-993).

## 0.31.12

### Patch Changes

- e232bfe: `fleet capture submit` takes two options (A11-1002). `--idle-before <minutes>` (1 to 60) makes the job hold its boxes and send them nothing for that long before its first capture, and `fleet job status` says until when. `--each-box` captures every page once on each leased box, and a capture never moves to another box. A job with either option is store version 4, so it needs the job service reinstalled (`fleet:jobs-install`).

## 0.31.11

### Patch Changes

- e364331: A trial deploy leases its boxes and writes their trial records before the play starts, the job service gives a box with a record to no job without `--trial`, and a job's manifest and status say when a box's captures name another worker code than it served as the job began (A11-983).

## 0.31.10

### Patch Changes

- 555d6c8: `lab:job --qualify-sha` refuses, before `pending` is posted, where `atomaut state:path lab-jobs` does not answer with a path (A11-976). It used to run the gate twice and post `failure` twice, which a release reads as a regression.

## 0.31.9

### Patch Changes

- 585f69d: A `fleet:deploy` without `--trial` now re-takes the fleet drift record for the boxes it read back, so a record taken during a trial no longer makes the job service refuse them until the next hourly check (A11-951).

## 0.31.8

### Patch Changes

- 71f9b00: `fleet:deploy` no longer sends the control checkout's branch name to a box (A11-948). From a control-only branch the box failed with `pathspec ... did not match`, and from a detached control checkout `git branch --force HEAD` was refused, leaving a later deploy to read back the trial commit. Every deploy now leaves a box on the core's `main` at the target commit, and refuses a box whose local `main` holds commits that exist nowhere else.

## 0.31.7

### Patch Changes

- fdfe4aa: A freeze whose read-back finds a lever wrong is applied and read again, up to three attempts, before the box fails (A11-936). On 2026-12-24 Windows restarted `wuauserv` between the freeze and its read-back on ten boxes of an upgrade and failed them all. Each such attempt is printed, and what a later one had to change is recorded as put back. A lever still wrong after the third read-back fails the box with the same message as before.

## 0.31.6

### Patch Changes

- 923af39: The deploy pins move forward to `@a11ign/screenreader-worker` 0.30.7 (guidepup 0.41.1, NVDA 2026.3.2, capture protocol 52) and to the core commit that locks it. Merging moves no box; `fleet:patch` does.

## 0.31.5

### Patch Changes

- 39bcf44: `own-nvda.yml` no longer fails on a box when a process of our NVDA exits between being listed and being stopped (A11-928).

## 0.31.4

### Patch Changes

- c760ac8: Lab job records go to the folder `atomaut state:path lab-jobs` prints, not `~/.cache/a11ign/lab-jobs` (A11-864). `run-job.yml` writes there and `lab:job --qualify-sha` reads there. When atomaut does not answer with a path, the reason is printed, no record is written or read, and there is no fallback.

## 0.31.3

### Patch Changes

- 898353b: A capture answered with a 5xx whose `fault` is `foreign-window` is no longer lost (A11-910): the fleet job service writes no record and hands the page to another live box, once per capture, with the window's name in `bounces`. A second one is a failed record. Two in a row take a box off its job, and one page's window is counted once per box.

## 0.31.2

### Patch Changes

- d88b192: The deploy pins move forward to `@a11ign/screenreader-worker` 0.30.0 (guidepup 0.41.1, NVDA 2026.3.2, capture protocol 50) and to the core commit that locks it. Merging moves no box; `fleet:patch` does.

## 0.31.1

### Patch Changes

- 531549a: A second run of a play that is still running is refused (exit 2) instead of stopping the first, and a run whose unit was stopped or replaced, or that ended 0 with no `PLAY RECAP`, exits 7 and is never reported as completed (A11-901).

## 0.31.0

### Minor Changes

- 37b00bc: A stale or broken checkout of control reaches the board (A11-839, step 3 of 3). `fleet status --json` lists `/root/control`, `/root/fleet-jobs` and the agents host's `fleet` checkout in `boxAlerts` when one is more than 24 h behind `main`, keeps failing to update, or has an updater that stopped. A manifest that cannot be read is now an alert on `/root/control` with exit 0, where it was a refused read with exit 1. A new `copies` field says how each copy stands.

## 0.30.5

### Patch Changes

- 290c34f: A capture job's `manifest.json` `agreement` compares only the boxes that captured, and names them in `agreement.boxes`, so an idle box on other versions no longer makes a job inconsistent (A11-857).

## 0.30.4

### Patch Changes

- 1343afd: A new play, `ansible/own-nvda.yml`, installs our own NVDA build beside guidepup's on named boxes, or removes it. It refuses the whole fleet (A11-814).

## 0.30.3

### Patch Changes

- 7a16cf0: The daily freeze fails only for something a person must act on (A11-835). Its timer fires hourly from 04:11 to 23:11 UTC and works on the working boxes not yet frozen that day: it wakes the ones that are off, leaves parked ones alone, and waits 45 minutes for leases. The unit fails at once for a lever that did not hold, and from 20:00 for a box not frozen that day. A lever that was put back and held passes and is counted. The day is in `runs/fleet-freeze-day.json`. `fleet status --json` lists each box the freeze missed, and each difference the drift check has failed for, in `boxAlerts`, with `check` and `reason`. Run `pnpm run fleet:freeze-schedule` to install the changed units.

## 0.30.2

### Patch Changes

- c339d96: A failed fleet job's reason and notes name its boxes and never their addresses (A11-862): a named job whose boxes do not come up, a count or `ready` job whose chosen boxes are all dead, and a facts read that fails.

## 0.30.1

### Patch Changes

- aacb266: A capture the page itself fails (a modal dialog holding it, a JavaScript dialog, a renderer over its limit, an ending on the error page) no longer counts toward dropping its box from a fleet job, and a 4xx no longer resets the count (A11-843).

## 0.30.0

### Minor Changes

- 808c4e9: The four units that bring `/root/control` to `main` (auto-off, drift, sweep and the daily freeze) now run `src/checkout-follow/follow.ts` first, in place of their own `git merge` (A11-839, step 2 of 3). A merge that changes the lockfile reaches the control machine together with its packages, or not at all. Each unit names `/var/lib/a11y-checkout-follow` as a state folder.

## 0.29.3

### Patch Changes

- c34a01c: `fleet:discover` exits only once its report has gone out (A11-855): over a pipe or ssh, a long `--json` answer was cut and did not parse. Exit codes are unchanged.
  
  With `--json --enroll`, what was enrolled is now said on stderr, so stdout is the JSON alone.
- 8008980: The lab's refusal of a missing or old `packages/lab` now says to run screenreader-fleet's `bootstrap-control-plane.sh`. It named `pnpm install` and `scripts/lay-layer.ts`, and neither lays it any more. `ansible/README.md`'s commands start from a checkout of this repository, not from `packages/control` in the core.

## 0.29.2

### Patch Changes

- dd7cac7: A deploy counts a box as read back only when the log shows what it served. A box stopped by another box's failure keeps its trial record and is named as `NOT read back` (A11-846).

## 0.29.1

### Patch Changes

- 5f48e0d: Control's carried copy of the inventory reader now reads `a11y_parked` (A11-856): a parked box is out of the capture scope, stays in the whole fleet, and a malformed mark is refused.

## 0.29.0

### Minor Changes

- 16fee21: Control's own checkouts can follow `main` together with their packages (A11-839, step 1 of 3). `src/checkout-follow/follow.ts` installs a new commit's packages in a staging folder before it moves the tree, so a failed install moves nothing. Two timers, not laid yet, keep the other two copies current when no fleet job is queued or running: `a11y-fleet-jobs-follow.timer` for `/root/fleet-jobs` (`ansible/fleet-jobs-follow-schedule.yml`) and `a11ign-fleet-cli-follow.timer` for the agents host's `fleet` command (`ansible/fleet-cli-follow-schedule.yml`). `fleet-cli-agents-install.yml` names the checkout where it now is, `~/.atomaut/fleet-cli`.

## 0.28.8

### Patch Changes

- 8cd9d1b: A fleet job is no longer lost to one box that does not wake (A11-834): a silent box is sent a packet again about every 20 to 37 s, a box that still does not come up is dropped by name and the job runs on the rest (`fleet capture submit --every-box` keeps the failure), and auto-off sees a job from the moment it is submitted, asking the queue once more directly before the shutdown.

## 0.28.7

### Patch Changes

- 04417dc: The hourly drift check fails only for drift (A11-835). It does not ask a parked box, and names it. A box on a trial somebody owns is reported as on trial, for the worker code and the NVDA that trial put there and for at most 48 h, and `fleet status` raises nothing for it. The unit fails once a difference is 2 h old; `fleet:drift` by hand still fails at once. `fleet status --json` gains `trials` and `trialsUnread`, and a trial record gains `nvda`.

## 0.28.6

### Patch Changes

- ff46e52: The deploy pins move forward to `@a11ign/screenreader-worker` 0.26.0 (guidepup 0.41.1) and NVDA 2026.3.2. Merging moves no box; `fleet:patch` does.

## 0.28.5

### Patch Changes

- 1d29d59: The control plane needs no GitHub token. The fleet-hold check reads the `fleet-gated` rows unauthenticated where `gh` has no login. The gate heartbeat asks the agents host's event receiver instead of reading a comment nothing writes any more, repeats its message every 24 hours and fails its unit on a bad verdict. `gate-heartbeat-schedule.yml` deletes the dead token file (A11-831).

## 0.28.4

### Patch Changes

- f00463f: `fleet:patch` upgrades one box first, then the rest together when every box is on the manifest's Windows build, otherwise one at a time. The first box must read back on the whole manifest before the rest start (A11-830).

## 0.28.3

### Patch Changes

- a2f2777: `ansible/remove-upload-services.yml` (A11-829) removes the closed guest Samba share, its packages, the upload server and their test files from the control plane. It replaces `ansible/close-upload-services.yml`.

## 0.28.2

### Patch Changes

- b76efd9: A parked box no longer refuses every deploy (A11-813). The inventory reader took the `a11y_parked: "..."` line that `park.yml` writes for a YAML block, so it named the box `a11y_parked`, and `fleet:deploy` refused to build a command from that name. Only a key with nothing after its colon opens a block now.

## 0.28.1

### Patch Changes

- fbd658c: A control play (`ansible/install-server.yml`) lays the install server on port 8099, which follows screenreader-fleet's `main`, and `fleet:watch` reports a served file that is not `main`'s (A11-827).

## 0.28.0

### Minor Changes

- ea9af26: A box can be parked (A11-825): `ansible/park.yml -e box=<worker> -e state=parked|ready` writes `a11y_parked: "<date>: <reason>"` on the worker in the control plane's inventory. A parked box leaves `boxAlerts` and is listed in `fleet status --json`'s new `parked`; the sweep, `fleet:wake` with no names and `fleet:converge` do not wake it; fleet and lab jobs never take it by `ready` or a count; a fleet, facts or lab job that names it is refused with the reason. It stays in the inventory, and waking it by name still works.

## 0.27.5

### Patch Changes

- 331d5c1: `ansible/close-upload-services.yml` (A11-826) stops and disables Samba and the upload server on the control plane, deletes nothing, leaves 8099 running and reads all of it back.

## 0.27.4

### Patch Changes

- 25c911a: `a11y_nvda` takes the wanted NVDA version: it installs that version when it is absent, keeps the other versions' folders (guidepup's installer deleted them), and returns the wanted one's folder. `fleet:deploy --trial` and `fleet capture submit --trial` take `--trial-nvda=<version>` for a candidate whose guidepup brings another NVDA than the manifest's. A read-only play, `ansible/nvda-relay-listener.yml`, passes only when something listens on TCP 6837 and only on loopback (A11-813).

## 0.27.3

### Patch Changes

- 9c1f526: `fleet:status` exits only once its report has gone out (A11-818): over a pipe or ssh, `--json` was cut (65,536 bytes through a Linux pipe, 16,384 through ssh) and did not parse. Exit codes are unchanged.

## 0.27.2

### Patch Changes

- a8d7e38: The worker role's last firewall task now reads back, and fails on, anything that would let the network reach NVDA's relay (TCP 6837): a profile that is off or whose effective default inbound action is not Block, an enabled inbound allow rule for TCP 6837 (any program, a range, a list), an allow rule for any port and program, an allow rule for NVDA's program, or a read that did not complete. It only reads and lays no block rule: one broke capture on a box, for a reason not known (A11-803; `GHSA-pgj9-93hp-rgjq`).

## 0.27.1

### Patch Changes

- 533db8e: The deploy pins move forward to `@a11ign/screenreader-worker` 0.23.11 and core `b5e32e5e0d357c6be06b9b059fcdd7928fa67140` (from 0.23.8 and `190b66eac`), on the gate `fj-20261221T112039Z-0aaef9` (A11-793: fleet agreement 99.52% overall, 99.79% focus order, 61 pages compared, bars 99.5 and 98). The worker's self-agreement report is added as `src/worker-agreement/0.23.11.json`, which the release gate requires. Merging moves no box; `fleet:patch` does.

## 0.27.0

### Minor Changes

- b21d96d: `fleet status [--json]` (A11-784): the `fleet` client has a `status` command that prints `{ readAt, sweptAt, boxAlerts: [{ box, condition: "unreachable" | "off-build", since }] }`, read from the sweep's since-record (`a11y-fleet-sweep.timer`) by `overdueOf`, the one place the 24 h and 2 h thresholds are applied. It runs `src/fleet-box-status/remote.ts` on the control plane from `/root/control`, exits 0 whenever the record was read, and exits 1 with one stderr line when it cannot be trusted (no record, a record over 26 h old, or an unreadable manifest). It never writes. `fleet-cli-agents-install.yml` reads it back.

## 0.26.3

### Patch Changes

- 5dc5901: The deploy pins move forward to `@a11ign/screenreader-worker` 0.23.8 and core `190b66eac6d8ac65abaf593ad4ef6f8fa1c6c8f7` (from 0.22.13 and `c08b67e5c`), on the full gate `fj-20261220T201008Z-362e5a` (A11-769: fleet agreement 99.7% overall, 99.9% focus order, 63 pages, bars 99.5 and 98). The worker's self-agreement report is added as `src/worker-agreement/0.23.8.json`, which the release gate requires. Merging moves no box; `fleet:patch` does.

## 0.26.2

### Patch Changes

- a230129: `fleet job status` of a done job no longer fails with "the service's answer was not JSON" (A11-766). `remote.ts`, `fleet-facts/remote.ts` and the `fleet` CLI called `process.exit` straight after writing to a pipe, which dropped everything past the first pipe chunk of a long answer (17,143 bytes arrived as 8,192 on the control plane); they now exit through `exitWhenFlushed`. An answer that arrives but does not parse is reported as unreadable, with its size, not as "could not reach". A `fleet capture submit --boxes ready` (or a count) that finds no box it may use, such as while every ready box is on a trial, now queues for up to 2 h (`noBoxWaitMs`) and fails then naming the last reason, instead of failing on arrival. A named job and a `--trial` job still fail at start.

## 0.26.1

### Patch Changes

- ee3b147: The drift check compares each box's display with the fleet's pin. `Display` joins the fields `fleet:status` and `fleet:drift` read (the expected `<width>x<height>` comes from `worker_display_mode` in the worker role's defaults, the box's value from `/health` `displayMode`), so a box on another display, such as the 1024x768 one that captured the narrow layout of two pages in A11-760's gate re-run, is named, out of new jobs and dropped from running ones, with `fleet:provision` as its remedy.

## 0.26.0

### Minor Changes

- ea7ac48: `fleet:status` records how long each box has been unreachable or off the build (A11-735). A new control-plane timer, `a11y-fleet-sweep.timer`, asks every 15 minutes whether a sweep is due (none yet, a day old, or a fleet job ended since). A sweep wakes the boxes that do not answer, reads the fleet again, and writes `/var/lib/a11y-fleet-sweep/since.json`: per box, `unreachableSince` and `offBuildSince` (ready but off `deploy-pins.json`, with the fields). `fleet:status` prints a line for a box over 24 h unreachable or 2 h off the build, with the action (power/network, or the converge command), and `fleet:status --json` carries the record as `since` (`sweptAt`, `boxes`, `overdue`, `unread`). A record that is missing, unreadable or over 26 h old is said so, never read as healthy. The exit code does not change. Install the timer with `ansible/fleet-sweep-schedule.yml`.

## 0.25.2

### Patch Changes

- 0fc7f1a: `ansible/tasks/converge-checkout.yml` passes its two guest scripts as `cmd:` instead of a free-form `win_shell:` string, which Ansible split on the apostrophes in the scripts' comments ("failed at splitting arguments"), so every non-trial `fleet:deploy` failed before it reached a box (A11-724). `deploy-converge-checkout.test.ts` pins the form.

## 0.25.1

### Patch Changes

- ca41cef: The deploy pins move forward to `@a11ign/screenreader-worker` 0.22.13 and core `c08b67e5c82de175d032d8d801816e1e45b33969` (from 0.15.0 and `1699241ae`), on the full gate `fj-20261219T091022Z-30d01d` (A11-724: fleet agreement 99.6% overall, 99.5% focus order, bars 99.5 and 98). Merging moves no box; the whole-fleet `fleet:deploy` does.

## 0.25.0

### Minor Changes

- fcbbddf: A trial has a lifecycle (A11-732). `fleet:deploy --trial` goes to every ready box unless `--limit` names a subset (printed as a `WARNING`), has no box cap, and needs `--owner=<ticket key>`; the boxes it takes are recorded on the control plane with their owner and start, and `fleet:status` prints `TRIAL` and `TRIAL ORPHANED` lines (and `trials` in `--json`) for a trial whose owner has had no fleet job for 2 h. `deploy.yml` moves a guest's core checkout through one converge step (`ansible/tasks/converge-checkout.yml`, `src/checkout-converge.ts`): a deploy without `--trial` puts a box ahead of, or diverged from, the manifest's core on the pinned commit, and a trial core must be the pin or a branch tip. `fleet capture submit --trial` accepts `--boxes ready` or a count. The top-level `fleet` usage line lists `job diff` and `job agreement` (A11-734).

## 0.24.1

### Patch Changes

- 2c4b247: The agents host's `fleet` command has an install path (A11-734): `ansible/fleet-cli-agents-install.yml` moves `~/.agent-org/fleet-cli` to control's `main` (or `-e fleet_cli_ref=`), installs the lockfile alone, rewrites the unchanged `~/.local/bin/fleet` wrapper, and reads back that `fleet job agreement` answers with exit 2 and `needs --dir` and that `fleet lease list --json` answers JSON, moving the checkout back to the recorded commit if not. The hand-placed October clone had no `fleet job agreement`.

## 0.24.0

### Minor Changes

- 3e1dd54: `fleet:deploy --trial` takes up to eight boxes in one `--limit=<box>,<box>,...` (A11-699, was two) and deploys them side by side, so a gate's eight boxes take about as long as one instead of about forty minutes. A box that fails is dropped and the rest go on: `deploy.yml` has a second play for a trial, sharing the first one's body, that does not end the play for every host, while a deploy without `--trial` keeps `any_errors_fatal: true`. The deploy prints one line per box and a `submit with --boxes <deployed>` line, and exits `6` when some boxes were dropped and at least one took the release (`src/fleet-jobs/trial-recap.ts`). The trial-deploy procedure in `docs/fleet-jobs.md` and `docs/worker-agreement/README.md` is one call.

## 0.23.3

### Patch Changes

- 8224f8a: The worker release gate procedure sends `frozenPage` on the dev-set job (A11-697), so the two passes capture the frozen copy in frozen-page mode.

## 0.23.2

### Patch Changes

- ba00809: The self-agreement report no longer counts a sweep cut by its deadline as disagreement (A11-694). A channel with `observed.<channel>.complete === false` in either pass is compared over the rows both passes reached; the rows one pass did not reach are reported under `incomplete` (units, share, channels, pages); the worker release gate refuses an incomplete share over 2% and a report that has none. U+FFFC and its comma separator are removed from every item before comparing. `fleet job agreement --dir <fetched job>` recomputes a finished job's report locally.

## 0.23.1

### Patch Changes

- 646baa2: A candidate worker release can be tried on two named boxes before the manifest moves (A11-673): `fleet:deploy -- --limit=<box>,<box> --trial=nvda-worker@<version> --trial-core=<sha>` puts it there, and `fleet capture submit --boxes <box>,<box> --trial nvda-worker@<version>` runs a job that may capture on them. `deploy-pins.json` is untouched, the drift check still reports the boxes as off the manifest, and every job without `--trial` is refused them as before. The job's manifest and `fleet job status --json` carry the trial.

## 0.23.0

### Minor Changes

- d903710: Every capture job reports the fleet's self-agreement (A11-668). A finished page job with two or more passes carries `selfAgreement` in its manifest: per channel and overall, with the causes of each difference. `fleet job status` prints it and `fleet job diff <id> [--page <url>]` shows the differing items side by side. A worker release proposed for `deploy-pins.json` needs a report at `src/worker-agreement/<version>.json` (61 pages, 99.5% overall, 98% focusOrder), checked by `src/worker-release-gate.test.ts`.

## 0.22.5

### Patch Changes

- b43311f: The daily freeze unit's header comment and `Description=` now name the Copilot eviction that the play it starts has run since A11-604 (A11-658). Nothing the unit runs changes. After merge, run `pnpm run fleet:freeze-schedule` on the control plane so the installed copy matches the repository again; until then the unit-drift reading shows `a11y-fleet-freeze-daily.service` as `differs`.

## 0.22.4

### Patch Changes

- bcf2360: A busy box is not a failed capture (A11-651). The fleet job service no longer writes a worker's `429` ("a capture is already in progress") as a failed capture: the page goes back to the queue, to another box in a page job, with the refusal kept in the manifest as `bounces`. A capture that times out before the client's hard deadline is re-queued once the box reports idle. A box that refuses or times out twice in a row leaves the job, named in `fleet job status` with its `/health` reason, and every box that leaves a job (refusals, three 5xx faults, drift) now hands its pending pages on to the boxes that are left, instead of failing them.

## 0.22.3

### Patch Changes

- 4d94bd7: The fleet reads pages at 1920x1080 and 100% scaling (A11-643). `worker_display_mode` moves from 1024x768, `worker_display_scale_percent` pins the scaling and the DPI is read back before and after the mode, the display logon task is registered by `display.yml` so a patched box keeps the mode, and provisioning lays the two control files the stamp hashes before it stamps. `deploy-pins.json` moves `core.commit` to `1699241ae` (a11ign/a11ign#5781) and `layers.nvda-worker` to 0.15.0, the release whose capture window is 1920x1080 and maximised; this package's `package.json` and `pnpm-lock.yaml` move with it. Merging moves no box: a deploy and a provision do.

## 0.22.2

### Patch Changes

- e4647ee: The daily freeze (`ansible/freeze.yml`) now runs the role's Copilot eviction after the freeze, so a box that was off when A11-592 was provisioned loses the apps the first day it is awake (A11-604). An app it removed is recorded in `putBack` as `Copilot app removed: …`, and a box whose eviction did not hold is in `failed`. A box that fails the freeze or the eviction now stays in the play, so the record is written even when every box fails: `ignore_errors` on the old `include_role` never reached the tasks it included.

## 0.22.1

### Patch Changes

- 8e3b828: The fleet workers no longer carry a Copilot app whose window can take the foreground from the browser (A11-592). A new `a11y_copilot` module, run by `ansible/roles/worker/tasks/copilot.yml`, stops the apps' processes, removes and deprovisions the `Microsoft.Copilot` and `Microsoft.MicrosoftOfficeHub` packages, uninstalls the Win32 "Microsoft Copilot" app that the Edge updater installs, and fails unless all of it reads back gone. `fleet:provision` runs it last. `patch.yml` runs it after an upgrade's installs, and reports a failed eviction instead of stopping with the fleet on two builds. `provisionRevision` does not move.

## 0.22.0

### Minor Changes

- 7dc71f9: The fleet facts job (A11-283): `fleet facts submit --boxes <n|all|names> --label <key>` is a new kind of job in the fleet job service. It books its boxes like a capture's, wakes each one, runs the read-only play `ansible/facts.yml` on it (the first play the service runs, [ADR 0005](docs/adr/0005-the-job-service-runs-one-read-only-play-the-facts-read.md)) and records the box's make, model and machine type, serial, BIOS version and date, CPU, RAM, each disk, free space on the system drive, Windows build, TPM and Secure Boot state. The play changes nothing, and that is held three ways: a static test of its modules, the runner's check that the callback's `changed` is 0, and the script's own `$Ansible.Changed = $false`. The facts are kept in `/etc/a11ign/fleet-facts.json` beside the inventory, one entry per box with `readAt`; a box that did not answer keeps its last facts, marked stale. `fleet facts show` prints them as a table. A facts job is written at store version 3, so an older service fails it by name. Nothing on any box changes; the fleet stays frozen.

## 0.21.0

### Minor Changes

- e1d40ca: The lab reaches the fleet job service, and the lab catalogue hands its capture jobs a label and boxes (A11-263, step 2 of 4). `ansible/fleet-jobs-lab-access.yml` makes `/root/.ssh/a11y-fleet-jobs` on the lab (never copied off it), puts its public half in the control plane's `authorized_keys` as `restrict,command="… src/fleet-jobs/gate.ts"`, checks control out on the lab at `/opt/a11y-fleet-cli`, writes `/etc/a11ign/fleet.env` and `/usr/local/bin/fleet`, and reads back from the lab that `fleet lease list --json` answers and that `id` over the key is refused. `src/fleet-jobs/gate.ts` runs `remote.ts` only in the form `controlPlaneTransport` sends (single-quoted arguments, no shell) and refuses every other command with exit 2; ADR 0004 gives the reasons. In `lab-job.yml`, `label` is a new published parameter, REQUIRED by every job that captures (`capture`, `capture-only`, both `capture-acceptance`, `capture-real-pages`, `retrain`, `everything`, `evidence-check`, `stability`, `gate-stability`, `gate-probe-order`, `capture-check`): a launch without it (or with one that is not a ticket key) is refused naming the parameter, by `lab:job` before any box is woken and by the playbook. Those jobs also set `A11Y_FLEET_BOXES` (the `workers` or `worker` name or count, else `ready`), `A11Y_FLEET_LABEL` and `A11Y_FLEET_WAIT` (the job's own timeout); a lab older than step 3 never reads them. `lab:pipeline` takes `--label=<ticket key>` and passes it to the stages that take one (a pipeline that captures is refused without it, before its unit starts), and a `--qualify-sha` run that names no label is booked as `qualify-<row>`. Revert: remove the three variables and the `label` parameter from the catalogue, the `--label` flag from `lab-pipeline.ts`, the default label from `qualification-run.ts`, and `gate.ts` with its play; remove the `a11y-lab-fleet-jobs` line from root's `authorized_keys` on the control plane.

## 0.20.0

### Minor Changes

- 60f729c: The fleet job service takes jobs of cases, for lab's captures (A11-263, step 1 of 4). `fleet capture submit --cases <file>` submits a job whose every capture has its own id, URL and `/capture` body, sent exactly (the page job's defaults are not merged in), and an optional `group`: every case of a group is captured on one box, one after another and in file order, and a group is never split, even after a restart (a group moves only whole and only while untouched). A group may carry `skipWhen`, which skips it, with nothing sent and no record written, when the box's `/health` environment matches the named fields. `fleet job recapture <id> --cases a,b --label <key>` prints a new job ID for named cases of a `done` case job; each case is pinned to the box its group was captured on, the job asks for those boxes by name so it queues and leases like any named job (A11-244), and its records are `<case>.a<attempt>.json`. A job of cases or a re-capture is store version 2 (the service reads 1 and 2; a page job is still version 1, and an older service fails a case job by name). The manifest of a case job gains `cases`, `recaptureOf`, each capture's `case`, `group` and `attempt`, and each box's whole `environment`. A job of pages behaves as before. Revert: remove `--cases` and `recapture` from `cli.ts` and `remote.ts`; a page job reads and runs as it did.

## 0.19.0

### Minor Changes

- fb99b46: Fleet booking, step 2 of 2 (A11-244): the scheduled fleet work takes leases from the lease ledger too, so it never lands in the middle of a capture. The hourly drift check (`fleet-drift.ts --record`) takes a shared `read` lease on every box no `maintain` lease holds; it reads beside a capture, because it sends only `GET /health` and `GET /progress`, the reads that already run during every capture. A box under `maintain` is not asked that hour: it is recorded in `skipped` as unread with its holder, and its last differences are carried. The daily freeze (`a11y-fleet-freeze-daily.service`) now runs `src/fleet-leases/freeze-daily.ts`, which takes an exclusive `maintain` lease per box, runs `freeze.yml --limit <the free boxes>` as batches, waits for the rest, and stops after 6 hours, naming any box it never got in `leased` in `runs/fleet-freeze-last-run.json` (carried into the hourly record's `freeze`) and failing the unit. The idle power-off produces its `lease-pending` (per box: a live `capture` or `maintain` lease, or a queued job that named it) and `batch-queued` (a job waiting for "any N" or `ready` boxes) signals from the ledger, and takes a non-queueing `maintain` lease across each `sleep.yml` dispatch. Re-run `pnpm run fleet:freeze-schedule` after merge to install the freeze unit's new `ExecStart`.

## 0.18.0

### Minor Changes

- c2a9683: Fleet booking, step 1 of 2 (A11-244): every fleet job leases its boxes through one lease ledger on the control plane, so jobs queue and never collide. The ledger is `/var/lib/a11y-fleet-leases/ledger.json` (`src/fleet-leases/`: a versioned JSON file written under a pid-checked mutex, with the booking rules, the estimated-start walk and the file kept apart). `capture` and `maintain` leases are exclusive; `read` is shared with `capture`; a ledger that cannot be read, or is of a version this code does not know, reads as every box held. The job service's in-memory claim is gone: a job joins the queue at its submission time (so a restart keeps every job's place), starts only when it holds the turn for boxes it can have (jobs are served in order; a job that names boxes reserves only those; a job for any N boxes or `ready` holds the head of the line so it is never starved), releases each box as soon as its own share of the pages is done, releases the lease when it ends (done, failed or cancelled), renews it every 30 s, and loses it 5 minutes after the last renewal if its service dies. `fleet job status` shows a queued job's `place: n of m`, its `estimated start` (or `unknown (why)`) and who it waits on, in text and in `--json` (`queue`); `fleet lease list [--json]` shows the leases and the queue. A box that leaves a running job, by three failed captures in a row or by a current difference in the hourly drift record (`runs/fleet-drift.json`), fails only its own unsent pages (`<box> left the fleet: <why>`, no longer moved to the other boxes), is named in `dropped`, and has its lease freed once its capture in flight ends; a box the drift record lists is not offered to a new job, and a job that names one fails at start. `a11y-fleet-jobs.service` gains the `a11y-fleet-leases` state directory. Step 2 adds the scheduled work (the drift check, the daily freeze, auto-off).

## 0.17.0

### Minor Changes

- a2c01f8: The fleet job service (A11-243): fleet work is a job you submit and follow by job ID, not a script in your own shell. `a11y-fleet-jobs.service` is a long-lived process on the control plane that owns a job store (`/var/lib/a11y-fleet-jobs`, files with one writer each) and runs each job's captures against the fleet over the workers' own `/capture`, so a job outlives the agent that submitted it. `fleet capture submit` takes the pages, the boxes (a number, `ready` or names), the capture options of the current scripts, a freeze reference and a label, and returns the job ID at once. `fleet job status [--json]` gives the state, progress per box, an estimated finish and the results' location; `fleet job wait --timeout <duration>` always ends (0 done, 1 failed with the reason, 3 cancelled, 124 timeout with the progress and what is left, 2 usage or unreachable); `fleet job cancel`, `list --label` and `fetch` complete it. Results are one record per page and pass plus a `manifest.json` (pages, boxes with their builds and versions, the pinned versions, start and finish) in a fixed place per job, copied to the agents host by `fetch`. Two jobs never share a box, a box that fails three captures in a row is dropped from its job, and a restart resumes every running job and takes again only the captures the dead process had sent. The CLI reaches the service over the control plane's ssh (a new `controlPlaneInvocation` beside `sshToControlPlane`), so there is no new port. It is put on the plane by `pnpm run fleet:jobs-install`, which runs the service from its own checkout, `/root/fleet-jobs`, and reads the heartbeat back. Nothing on any box changes; the fleet stays frozen.

## 0.16.0

### Minor Changes

- 5a7a48f: The fleet upgrades only in one deliberate whole-fleet run, and is watched between runs (A11-205, step 3 of 5; the decision is `docs/adr/0001`). `fleet:patch` is now a chain: `pnpm run fleet:patch` prints the plan (which box has nothing to upgrade and what each other box is missing), and `fleet:patch -- --apply` runs `deploy.yml`, then `patch.yml` one box at a time, then a read of EVERY box against `deploy-pins.json`, stopping at the first failure and naming the box. `patch.yml` takes its target only from the manifest (Windows release, build and exactly the manifest's KB through `win_updates`' `accept_list`; the newest build any box reports is no longer the target), refuses a box above the manifest by name and never rolls it back, installs the manifest's Node, NVDA and Edge and the display driver pin through the role's own task files, freezes again in `always:`, and ends by reading every box against the whole manifest. A new `fleet:drift` (`src/fleet-drift.ts`) reads every box's Windows build, Edge, NVDA and worker code against the manifest and names every difference (exit 3; a box that does not answer is unread, exit 4 when none does); `fleet:freeze-schedule` installs `a11y-fleet-drift.timer`, hourly and read-only, which writes `runs/fleet-drift.json`, and `fleet:watch` mirrors it to `runs/fleet-drift-mirror.json` for the chairman's announcement channel. A box that differs is out of capture: `lab:job` reads the workers it needs just before it dispatches and leaves a drifting one out of a whole-fleet pool as `drift_excluded` (a job that names one is refused, and a read that cannot be made refuses). The patch window's unit names are removed from the unit-drift derivation. Adds control's first ADR and the README sections on the deliberate upgrade.

## 0.15.0

### Minor Changes

- 5cc99d6: Nothing on a fleet box upgrades by itself (A11-205, step 2 of 5). `ansible/roles/worker/tasks/freeze.yml` holds every lever that stops a self-updater, values included and none of them in `defaults/main.yml`: Windows Update (`NoAutoUpdate`, `UseWUServer` with an unreachable `WUServer`/`WUStatusServer`, `DoNotConnectToWindowsUpdateInternetLocations`, the target release held at the manifest's, the driver exclusion, `wuauserv`, `UsoSvc` and `WaaSMedicSvc` at `Start=4`, the Update Orchestrator, Medic and Store scan tasks disabled, Medic's TrustedInstaller-owned keys handled through a one-shot TrustedInstaller task), the Edge updater (services off, `MicrosoftEdgeUpdate*` tasks unregistered, every updater binary renamed to `*.a11y-frozen`, one outbound block rule per binary), the Store (`AutoDownload=2`, `InstallService` off) and Defender's signature updates (reported, not fought). The Windows Update deferral (30 days quality, 365 days feature) is deleted from every box. The role runs the freeze on every provision; `ansible/freeze.yml` re-applies only the freeze to every reachable box and names the ones it did not reach; `fleet:freeze-schedule` installs `a11y-fleet-freeze-daily.timer` and removes the patch window. `fleet:freeze-proof -- --limit=<box>` shows each lever holding from the box. The Edge install is a block whose `always:` freezes, the 15-minute Edge guard now only reports, NVDA's update check and the add-on store's are turned off by a new `a11y_nvda_updates` module and an NVDA that is not the manifest's is refused, and `patch.yml` lifts only the Windows levers and freezes again in `always:`. The 28-day patch window is removed: `patch-schedule.yml`, `fleet:patch-schedule`, `--scheduled` and its window flags, the patch run record and `fleet-watch`'s `patch-window-missed` line.

## 0.14.0

### Minor Changes

- 425aeb1: `deploy-pins.json` is the fleet's one pins manifest (A11-205, step 1 of 5). It gains `windows` (release, build and the cumulative-update KB), `edge` (version, MSI URL and hash), `nvda` and `node` (version and a checksum per architecture), beside the worker release and `core.commit` it already held. The worker role derives `worker_edge_*` and `worker_node_*` from it and keeps no Edge, Node, NVDA or Windows literal; the Intel display driver pin stays in `defaults/main.yml` as the one declared exception. `src/fleet-pins.ts` is the one reader. `fleet:status` compares every reachable box with the manifest, field by field (Windows build, Edge, NVDA, worker code), and names the box, the field, what it has and what the manifest wants (`fleet OFF THE MANIFEST`); any difference, or a manifest that cannot be read, exits 3, and `--json` carries `drift` beside `buildSplit`. Its advice no longer says to converge forward to the newest build. Renovate's two managers and `fleet-watch`'s Edge-pin reading read the manifest. Nothing moves a box: this step changes what is compared, not what is installed.

## 0.13.48

### Patch Changes

- b785ff8: `fleet:deploy` registers the `a11ysrv` task before it restarts it, reads the registered action back and refuses a box whose task does not start the published launcher (A11-204). The deploy used to restart a task it never registered, so a box whose task still started the laid `packages\nvda-worker\src\run-server.cmd` (an orphan since a11ign/a11ign#5546, v0.9.0 on a11y-worker-11) kept serving that tree through the restart and through the reboot `verify-code.yml` escalates to: the logon trigger starts the registered action, not the code the deploy laid. The two registration steps move unchanged from `roles/worker/tasks/tasks.yml` into `roles/worker/tasks/worker-task.yml`, which the role imports and `deploy.yml` runs, so the registration is defined once.
  
  `fleet:status` reads each box's worker code (`/health.code`) as a fourth field of the build split: a code split, or a reachable box that reports no code, prints `fleet BUILD SPLIT — Worker code: <hash> on <boxes>; …` and exits **3**, and an agreeing fleet names its one code in the `fleet builds AGREE` line. The old `fleet SPLIT — N different code hashes` line, which named no box, said "Nothing is broken" and exited 0, is gone; `codes` stays in `--json`.

## 0.13.47

### Patch Changes

- 3fed7d8: The fleet's Edge pin follows forward to `156.0.4314.42` (A11-183), the Edge updater is held by a guard that can do it, and `fleet:status` fails on a build split. The fleet had split three ways on Edge (155.0.4283.45, .62 and 156) because the guard task failed on every run: it runs as SYSTEM, and the `edgeupdate` service's security descriptor gives SYSTEM no `SERVICE_CHANGE_CONFIG`, so `Set-Service -StartupType Disabled` threw under `$ErrorActionPreference = 'Stop'` before the record was written, and nothing said so.
  
  `edge-version.yml`: the role stops any running `MicrosoftEdgeUpdate*` or `MicrosoftEdge_X64_*` process before it installs (on a11y-worker-11 the updater was installing 156 itself with its service and tasks `Disabled`, and the pinned MSI failed with error 1722), the guard repeats from a `time` trigger with no duration (a daily trigger with a one-day repetition does not begin repeating after a registration until the next midnight, so the guard went quiet on every box it was re-registered on), and the guard writes the start type through `HKLM:\SYSTEM\CurrentControlSet\Services\<name>` (`Start` 4), stops any running `MicrosoftEdgeUpdate*` process, handles each task, service and process on its own, always writes its record (with a new `failed` key) and exits non-zero when anything stayed on. The closing assertion starts the guard and requires a newer record, result 0 and nothing it could not change. `firewall.yml` blocks `MicrosoftEdgeUpdate.exe` outbound on every profile as a second lever, and proves the rule. `worker_edge_version`, `worker_edge_msi_url` and `worker_edge_msi_sha256` move to the newest Stable x64 MSI (published 2026-10-22); `worker_edge_allow_downgrade` stays `false`.
  
  `fleet-status.ts` reads each box's own Edge, NVDA and Windows build and the guard's state: a split, a box that reports no value, or a reported guard state other than `ok` (a worker that sends no `edgeUpdaterGuard` at all is named UNREAD and is not a failure) prints `fleet BUILD SPLIT` / `fleet Edge updater NOT HELD` naming the boxes and values, carries the reading as `buildSplit` in `--json`, and exits **3**, the code `capture-fleet-guard` uses to refuse an inconsistent fleet. `fleet-converge.ts` reads exit 3 as `failed`, not `unknown`. `edge-pin-parity.test.ts` declares `BOOTSTRAP_LAG` (the previous whole pin) because control's fleet layer stays at 0.11.0 until the core's lock moves to 0.13.2, which carries the new bootstrap pin.

## 0.13.46

### Patch Changes

- 62e1e6f: The Ansible collections install from their GitHub repositories at exact release tags, not from Galaxy (A11-210). Galaxy's artifact downloads returned 500 on 2026-10-24 and stopped every pull request's `ansible` job. `ansible/requirements.yml` lists each collection as `type: git` at the tag its old `>=` range resolved to that day (`ansible.windows` 3.9.0, which installs as 3.9.1; `community.windows` 3.3.0; `community.general` 13.5.0; `ansible.posix` 2.2.2), with `community.library_inventory_filtering_v1` 1.1.5, which `community.general` depends on, so the install asks Galaxy for nothing. CI installs through one composite action that caches `~/.ansible/collections` on the file's hash, installs only on a miss and cannot reach Galaxy; `ansible-collections-cache.yml` saves that cache on `main`. `src/requirements-from-git.test.ts` holds the file to git sources and exact tags.

## 0.13.45

### Patch Changes

- 6cef7e9: `ansible/patch.yml` moves a box across a Windows release through Microsoft's Installation Assistant (A11-31): a box whose `CurrentBuild` is below the target's has the Assistant fetched and its signature checked, runs it detached, waits for Setup's own `SetupPhasePostFinalize`, and is restarted once by the play's `win_reboot`. `win_updates` no longer asks for `Upgrades` (it marks the update installed without running Setup), and `UsoClient.exe StartInstall`, the BCD wait, the `staged but not switched` refusal, the pre-download and the 7200 s restart guess are removed. The restart carries its own `timeout`. A pass with no target, or a box on the target's release, is unchanged. Proven live on 11 boxes by the same route run from a scratch play; the edited `patch.yml` itself is proven on worker 14 (see the PR).

## 0.13.44

### Patch Changes

- 6db36c3: `fleet:deploy` puts a guest on a core that pins `@a11ign/screenreader-worker` 0.13.13 (a11ign/a11ign#5701, the release carrying the a11ign/a11ign#5697 fix): `deploy-pins.json` moves `core.commit` from `e1beb9034` (which resolved 0.13.4) to `721e2b88e` (a11ign/a11ign#5702, row #5700), and `layers.nvda-worker` to 0.13.13 with the registry's integrity; this package's own `package.json` and `pnpm-lock.yaml` move with it. `control-has-no-dependencies.test.ts` pins the 0.13.13 closure entry.

## 0.13.43

### Patch Changes

- 33b7b6c: `deployedToNothing` no longer calls a run that reached no hosts when the PLAY RECAP shows a host that ran tasks (`ok=<n>`, n above 0): `patch.yml --limit a11y-worker-12` finished `ok=18 failed=0` and the wrapper exited 5 because the log also carried the absent in-tree inventory's `Unable to parse` warning and a `skipping: no hosts matched`, which also left the completed patch window unrecorded (a11ign/a11ign#5311). A log with those signatures and no ran host in the recap is still refused (`src/fleet-playbook.ts`, `src/deploy-reached-no-hosts.test.ts`).

## 0.13.42

### Patch Changes

- 8fed77e: The fleet watch raises a box whose own reported Edge version is not the role's pin (a11ign/a11ign#5660): `edge-pin: <box> <version> (pin <pin>)`, one line per box, before capture day and not as the `browserVersion` refusal during one. The reading is each box's own `/health` report (`fleetStatus` now carries `browserVersions`, agreeing or not) against `worker_edge_version`, so a fleet that agrees on the wrong build is raised too. `edge-pin-parity.test.ts` locates its files from its own path, so it runs in control's checkout as well as the core's lay (`src/fleet-watch.ts`, `src/fleet-status.ts`).

## 0.13.41

### Patch Changes

- 2b10684: `fleet:deploy` installs the plane's locked layers itself when `node_modules/` lags a merged pin (a11ign/control#5596, after #5155 and #5556): where the plane's lockfile declares the released layer and `node_modules/` holds the release before it, the play runs `pnpm install --frozen-lockfile` in the plane's checkout once, says so on stdout, reads again, and refuses if the layers still disagree. Every other lag stays a refusal or a note: no release installed, a lockfile that names none, and a plane whose own lockfile is behind the declaration (`src/layer-checkouts.ts`, `src/fleet-playbook.ts`).

## 0.13.40

### Patch Changes

- 3f3049b: `fleet:deploy` puts a guest on a core that pins `@a11ign/screenreader-worker` 0.13.4 (a11ign/a11ign#5593): `deploy-pins.json` moves `core.commit` from `7e751f5` (which resolved 0.13.1, the release whose junction start-up fails, screenreader-worker#66) to `e1beb9034` (a11ign#5591), and `layers.nvda-worker` to 0.13.4 with the registry's integrity; this package's own `package.json` and `pnpm-lock.yaml` move with it. `layer-installed-lag.test.ts` now derives the declared release in its refusal assertions and `control-has-no-dependencies.test.ts` pins the 0.13.4 closure entry, so the next bump moves one file.

## 0.13.39

### Patch Changes

- c95d9e1: A fleet play refused for a failed hold read names the cause (a11ign/a11ign#5586): when `agent-org gate-snapshot-read` fails, the refusal quotes the child's first non-empty stderr line with its exit status (cut at 200 characters and marked), instead of Node's `Node.js v24.21.0` footer. The refusal still refuses; a read that succeeds, or prints unparseable stdout, is unchanged (`src/fleet-playbook.ts`).

## 0.13.38

### Patch Changes

- 336fde2: A manager's fleet-hold read now comes from the gate's snapshot, not the API. The host's `gh` refuses a manager's `issue list --json body` before making any call, so `fleet:deploy` and `fleet:provision` were refused from a manager account on every run, including when no hold existed (a11ign/a11ign#5155, row a11ign/a11ign#5575). The read follows that refusal to `gate-snapshot-read rows --json` and fails closed, every way the snapshot can be missing: unreadable, older than 15 minutes, a row without labels, or a fleet-gated row without its body. Every other caller runs the live `gh issue list` with the same argv as before. Revert: restore the `readFleetGatedIssues` body and delete `readGateSnapshot`, `gatedRowsFromSnapshot` and the two constants beside it.

## 0.13.37

### Patch Changes

- 0f64ee0: A fleet write reads the control plane's installed layers before it moves the plane (a11ign/a11ign#5556). A merged pin bump reaches the plane's checkout by `git merge --ff-only` and nothing installs afterwards, so its `node_modules/` could hold `@a11ign/screenreader-worker@0.13.0` under a lockfile resolving `0.13.1`, and the move's own layer judgement refused only after the merge, spending the first write of a covered run. The command now asks first, read-only, and refuses with exit 2 naming the installed release, the one the plane's lockfile resolves and the one `deploy-pins.json` declares, with `pnpm install --frozen-lockfile` in `/root/control` as the remedy. That install is a write to the control plane and is not made by this change. A plane whose own lockfile is behind the declaration is a note and not a refusal, because the move is what brings it forward.

## 0.13.36

### Patch Changes

- f327d4b: The ADR 0038 leak rehearsal (`ansible/auth-leak-check.yml`) starts the published `run-server.cmd` under `node_modules\@a11ign\screenreader-worker\launcher\`, the file the `a11ysrv` task runs since a11ign/a11ign#5551, and passes the repo root as its working directory. Its pre-run existence check names the published fleet and worker files, not the laid `packages\worker-fleet` and `packages\nvda-worker` trees (a11ign/a11ign#5552).

## 0.13.35

### Patch Changes

- 5616a8d: The `a11ysrv` scheduled task launches the published `run-server.cmd` under `node_modules\@a11ign\screenreader-worker\launcher\`, the file the provision stamp hashes, and passes the repo root as its working directory (a11ign/a11ign#5551). It used to launch the laid `packages\nvda-worker\src\run-server.cmd`, which the stamp does not cover. The task is re-registered by a whole-fleet `fleet:provision`, not by `fleet:deploy`. `a11ycheck` stays on the laid capture-check launcher, because the release ships none.
- fe04008: The lab job's post-install pin assertion (`ansible/tasks/run-job.yml`) judges a laid layer by the `version` the install put under `node_modules/<package>/package.json`, against its `deploy-pins.json` version, instead of by its tag's commit. At the core commit in use the install does not re-lay a laid tree (a11ign/a11ign#5546), so the tree keeps its old tag and the assertion refused a lab that was on its pin (a11ign/a11ign#5548, a11ign/a11ign#5155). A clone keeps the commit assertion, and the reading has the guest's shape (`ansible/deploy.yml`). Revert: restore the single "Read each layer AFTER the install" task and the pin assertion's previous `that:` in `ansible/tasks/run-job.yml`, and drop the "Which release deploy-pins.json names for each layer" set_fact; the lab then judges a laid tree by its commit again.

## 0.13.34

### Patch Changes

- b22e3ee: `fleet:deploy` judges a laid worker or fleet tree by the release the install put under `node_modules/@a11ign/<package>`, against `deploy-pins.json`'s `version`, instead of by the commit its stale `.layer-ref` tag names (a11ign/a11ign#5546, #5155): at the core's pinned commit nothing re-lays the tree, so the old post-install assertion refused every guest. A layer held as a clone is still judged by commit. `deploy-pins.json` moves to what the core commit's lockfile resolves, `@a11ign/screenreader-worker` 0.13.1 and `@a11ign/screenreader-fleet` 0.11.0 (version and integrity together), and `src/layer-pins-core-lock.test.ts` fails when the two disagree. Revert: restore the previous `deploy.yml` read and assertion and the 0.13.0/0.10.2 pins.

## 0.13.33

### Patch Changes

- 6299967: `layerCodeVersion` answers a published layer from its installed release when no `packages/<layer>` checkout exists, so `fleet:deploy` passes its first task on the plane (#5540).

## 0.13.32

### Patch Changes

- 828f4ec: `fleet:deploy`'s first task resolves the control checkout as its root (`playbook_dir/..`) and imports `./src/layer-checkouts.ts`, instead of climbing to `/` and importing `./packages/control/src/...` (a11ign/a11ign#5532).

## 0.13.31

### Patch Changes

- 208d118: `lab:fetch` writes the artifact under the control checkout that ran it (`runs/fetched/` beside `ansible/`), not three directories above it. The old destination climbed to `/` from every checkout (a11ign/a11ign#5521).

## 0.13.30

### Patch Changes

- 8c2ccae: `deploy.yml` puts every guest's core checkout on a commit the repository DECLARES, not on whatever `--ref` names (a11ign/a11ign#5515, the `deploy.yml` half). `deploy-pins.json`'s `core` is that commit (`remote` and a full 40-hex `commit`), read by `src/layer-pins.ts` and refused by name when it is a branch, a short sha or a non-GitHub remote. `fleet-playbook.ts` passes it as `a11y_expected_commit` to the core plays, `provision-role.yml` included, and no longer hands them control's own `rev-parse`. `--ref` now selects only the guest's checkout branch, so a ref whose tip does not include the pinned commit fails loudly at the merge or the assertion. Moving the core is a pull request that changes `commit` alone; `src/core-pin.test.ts` asks the core's remote for the pinned object (opt-in with `A11Y_CHECK_CORE_PIN=1`, because no test fails when the network does). Revert: restore `deploy.yml`'s own core `rev-parse` and drop `core` from `deploy-pins.json`.

## 0.13.29

### Patch Changes

- 70e8738: `ansible/provision.yml` (the manual path, not `fleet:provision`) checks every git call in its guest fast-forward and asserts the guest's HEAD is the commit it resolved, as `provision-role.yml` does since a11ign/a11ign#5512 (a11ign/a11ign#5515). Before, the step was three bare commands, so its exit status was `rev-parse`'s and a merge that could not run printed `changed` on a box that never moved. The commit is resolved on the guest (`rev-parse --verify`), so a commit the guest does not hold fails the box and is named; the report line reads the last line of the output rather than the whole of it. The short sha the step printed is gone: a short sha cannot be compared with the full one the assertion checks.

## 0.13.28

### Patch Changes

- 4ca3875: `fleet:provision` no longer hands the guests a commit of the control repository they cannot hold: the role fast-forwards each guest's core checkout to its own `origin/main`, checks every git call, and fails the box by name when the guest is not on the commit it resolved (a11ign/a11ign#5512).

## 0.13.27

### Patch Changes

- 4574e5b: The patch-window unit carries its control-plane key (a11ign/a11ign#5506): `ansible/patch-schedule.yml` renders `Environment=A11Y_PVE_KEY={{ patch_plane_key }}` into `a11y-fleet-patch-window.service`, so the 02:00 run no longer dies on `A11Y_PVE_KEY is required`. `patch_plane_key` has no default and is not committed; the playbook refuses when it is empty. Re-laying the unit on the plane is a fleet write (a11ign/a11ign#5511).

## 0.13.26

### Patch Changes

- 56f85d8: The gate heartbeat unit runs `gate-heartbeat.ts` from control's own checkout at `/root/control` (the path `a11y-fleet-auto-off.service` already names, #5312), not from the laid copy at `/root/a11y-witness/packages/control`. Nothing the heartbeat needs is in that copy, and the laid path is what a11ign#5440 removes. Revert: restore the `ExecStart` path to `/root/a11y-witness/packages/control/src/gate-heartbeat.ts`.

## 0.13.25

### Patch Changes

- afdabdf: The worker role's Edge-updater guard task writes its repeat trigger's `repetition` as a mapping, which `win_scheduled_task` accepts, so `fleet:provision` no longer fails on every box at "Register the guard task" with `Index was outside the bounds of the array` (a11ign/a11ign#5472).

## 0.13.24

### Patch Changes

- 1a322aa: The worker role creates `C:\ProgramData\a11ign` before it lays the Edge-updater guard script, so `fleet:provision` no longer fails on every box that lacks it (a11ign/a11ign#5466). The directory is writable only by SYSTEM and Administrators, and Users can read it, because the script runs as SYSTEM and the unelevated worker reads the guard's record from it.

## 0.13.23

### Patch Changes

- 9c65587: `fleet:provision` (and every playbook that pins layers) no longer refuses in the control plane's remote sync for a layer control holds as a published dependency (a11ign/a11ign#5445). `layerMoveShell` ended in a refusal naming `/root/control/packages/<path>`, a directory the plane's plain clone (a11ign/a11ign#5312) never holds, so the sync stopped before the playbook on `nvda-worker` and `screenreader-fleet`. A layer whose `deploy-pins.json` entry declares a `package` and `version` is now judged by the release installed under `node_modules/<package>/`: accepted when `package.json` names the declared version, refused (exit 4) naming the layer, the release and what the directory holds when it does not or when nothing is installed. A clone and a laid tree are moved and judged as before, and a layer declaring no release still refuses.

## 0.13.22

### Patch Changes

- b5025d6: The in-tree inventory fallback is `ansible/inventory.yml` under the control plane's checkout (`/root/control`), the directory `ansible.cfg` sits in, not `packages/control/ansible/inventory.yml`, which that checkout does not have (a11ign/a11ign#5425). The installed `/etc/a11ign/inventory.yml` is still read first, so a plane with the durable copy is unaffected. Revert: restore `packages/control/ansible/` in `inventorySources` in `src/control-plane-fleet.ts`.

## 0.13.21

### Patch Changes

- 08f5bbb: `lab-job.ts` and `lab-watch.ts` resolve `ansible/` from the file itself instead of spelling the core's `packages/control/ansible` (a11ign/a11ign#5426). Both run on the control plane, whose checkout is control's own repository (`/root/control`, a11ign/a11ign#5310) with `ansible/` at the top; there the old `new URL("../../../")` working directory was `/` and every path missed. `lab-job` now runs `ansible-playbook` with `ansible/` as its working directory, like `fleet-playbook.ts`.

## 0.13.20

### Patch Changes

- e5ba4cc: The fleet playbook enters the control plane's checkout at `/root/control` (`CONTROL_PLANE_CHECKOUT = "control"`, the path `ansible/patch-schedule.yml` names as `patch_checkout`, a11ign/a11ign#5306) and runs Ansible from its `ansible/` directory, not `packages/control/ansible`, which that checkout does not have. The playbook unit's `--working-directory` and the patch target probe both use the one `ANSIBLE_ON_THE_PLANE` path, so `fleet:patch --apply` no longer fails on the remote sync or the probe (a11ign/a11ign#5310). Revert: restore `CONTROL_PLANE_CHECKOUT = "a11y-witness"` and `packages/control/ansible` in `fleet-playbook.ts`.

## 0.13.19

### Patch Changes

- cd81a9a: The control-host install playbook (`ansible/control-host-install.yml`) also lays control's own checkout at `/root/control` from `origin/main`, the pnpm that control's `packageManager` field pins (refusing anything but an exact version), and control's production dependencies from the lockfile alone (`pnpm install --frozen-lockfile --ignore-scripts --prod`), so a rebuilt control plane has the working directory and pnpm its units name (a11ign/a11ign#5410, a11ign/a11ign#5306). The loader assertion still runs last and installs nothing. Revert: delete the checkout, pin-read, pin-assert, corepack and install tasks and the `control_repo_url` and `control_checkout` vars; the playbook then lays only the host value again.

## 0.13.18

### Patch Changes

- 2cd6a65: The fleet auto-off unit runs `src/fleet-auto-off.ts` from control's own checkout (`WorkingDirectory=/root/control`, a11ign/a11ign#5306, #5312) and no longer runs `scripts/lay-layer.ts`, which a11ign#5087 deleted, so every tick had refused `cannot-tell`. Its `ExecStartPre` keeps the follow-`main` fast-forward and lays nothing: `@a11ign/worker-fleet` comes from `pnpm install` in that checkout. Revert: restore the unit's `WorkingDirectory=` and `ExecStart=` lines and the two `lay-layer.ts` steps in `ExecStartPre`; the unit then runs the laid copy again.

## 0.13.17

### Patch Changes

- 821dfbf: Control's fleet auto-off runs from control's own checkout (a11ign/a11ign#5312, #5335, ADR 0045 cut 9). `REPO_ROOT` is the checkout's root, and the git-safe environment, protocol guard, code-drift and pnpm-executable helpers come from the published `@a11ign/screenreader-fleet` 0.10.2 (`src/git-safe-env.ts` re-exports the first, so the core's git-spawn guard still sees it). `package.json` declares exactly the two published layers at their `deploy-pins.json` versions, and `tsx` as a dev tool. `CORE_REF` moves to `c5dddb33` and `ci.yml` lays the three layers itself, since the core no longer does. The `valueAt` / `edgeUpdaterGuard.state` re-carry (#5021) is restored in `worker-fleet-carried.ts`. The lab's scripts moved out of the core's root `package.json` (cut 9, #5087) into the lab's own from v0.1.40, so `deploy-pins.json`'s `lab.tag` moves v0.1.28 -> v0.1.40, `lab-job.test.ts` resolves `npm run` names and script paths through the lab as well as the core, and the lay copies `pnpm-lock.yaml`. `layer-checkouts.ts` resolves a layer's `path` from the checkout's own root (`layersRootOf`), the tree above only where the package is laid at `packages/control`. Revert: restore `CORE_REF`, the lab tag and the `../../worker-fleet` imports.

## 0.13.16

### Patch Changes

- f6cd740: Control's Region test files take the screenreader-fleet originals from `@a11ign/screenreader-fleet` package exports instead of `../../worker-fleet/src/`, and the package is a pinned devDependency at 0.9.0. The carried copy keeps the reading the old pin carries; the `edgeUpdaterGuard.state` re-carry (a11ign/a11ign#5021) returns with the pin bump (a11ign/a11ign#5312). The display-mode runtime harness and the `.ps1` reads are gone: no published tarball ships the harness, and the stamp test reads the script from the package. One reference remains: `protocol-guard` is imported by path in `fleet-playbook.test.ts`, blocked on the pin bump to 0.11.0 (a11ign/a11ign#5312).

## 0.13.15

### Patch Changes

- 83c6e4d: Control's lab imports are control's own (a11ign/a11ign#5372, ceo's ruling on a11ign#5335). `post-qualification-status` reads its verdict types from a carried copy, `src/lab-carried.ts`, exported as `@a11ign/control/lab-carried`, instead of reaching `../../lab`. The three tests that read the lab's scripts and corpus move to a11ign/lab (a11ign#5379). No behaviour change.

## 0.13.14

### Patch Changes

- 886795d: `src/fleet-layer/` no longer exists (a11ign/a11ign#5345, step 2 of ruling B on #5335). Its tests that read control's own files live in `src/control-owned/`, a sibling, so every `../..` read keeps its depth; the ones whose destination had merged (a11ign/screenreader-fleet #41, a11ign/lab #105, core #5357) are deleted from control rather than kept as a second copy. Four worker-text tests, the doctor `LIVE` judge-package test and the worker-index half of `no-win32-imports` have no merged destination and stay in `src/control-owned/` until their owner rows land.

## 0.13.13

### Patch Changes

- 1c77f39: Six control modules (`fleet-playbook`, `fleet-discover.test`, `fleet-switch.test`, `fleet-build-incident.test`, `fleet-watch.test`, `fleet-status.test`) take `WORKER_GROUP`, `groupPerLine`, `workersFromInventory` and `fleetConsistency` (with `MUST_MATCH` and `REPORTED_ONLY`) from `worker-fleet-carried.ts` instead of `../../worker-fleet/src/fleet-env.ts` and `fleet-consistency.ts`, paths the core's lay stopped providing at a11ign/a11ign#5175 (a11ign/a11ign#5349, the last of three steps split from #5344 under ruling B on #5335). The carried copies were already compared with the originals by `worker-fleet-carried.test.ts`, which now also pins that these modules import the copy and none names `fleet-env` or `fleet-consistency` by path.

## 0.13.12

### Patch Changes

- 330fb58: `fleet-auto-off` and `fleet-status`'s test take `requestJson` from `worker-fleet-carried.ts` instead of `../../worker-fleet/src/worker-http.ts`, a path the core's lay stopped providing at a11ign/a11ign#5175 (a11ign/a11ign#5346, step 1b of ruling B on #5335). The carried copy was already compared with the original by `worker-fleet-carried.test.ts`, which now also pins that these two import it and neither names `worker-http` by path. The closure test in `fleet-auto-off.test.ts` and the `check-worker-code` reader in `layer-checkouts.test.ts` now read the layer through its resolver and the layer's own files.

## 0.13.11

### Patch Changes

- e25a9d0: Six control modules (`fleet-auto-off`, `fleet-converge`, `fleet-playbook`, `lab-failed-units`, `lab-pipeline`, `post-qualification-status`) take `refuseUnknownFlags` and `flagValue` from `worker-fleet-carried.ts` instead of `../../worker-fleet/src/cli-flags.ts` (a11ign/a11ign#5344, step 1 of ruling B on #5335): a path the core's lay stopped providing at #5175. The carried copy was already compared with the original by `worker-fleet-carried.test.ts`, which now also pins that these six import it and none names `cli-flags` by path.

## 0.13.10

### Patch Changes

- b28826f: `patch.yml` downloads the feature update before the install on a target pass (a11ign/a11ign#5314): a box with nothing staged used to meet the update at the install, where WUA failed the download with HRESULT 0 and left nothing for a switch to commit. The new `win_updates` task is `state: downloaded` on the Upgrades category alone, and a verdict fails the box by name when that pre-download failed, quoting WUA's own `Download result` lines from the module's log. A pre-download that did not fail, including one that finds the update already downloaded, passes through unchanged, and `--check` runs neither task.

## 0.13.9

### Patch Changes

- 77ce75e: The fleet-hold read now names `a11ign/a11ign`, where the rows live, instead of asking the checkout's own remote. From control's checkout that remote is `a11ign/control`, which has issues disabled, so every write play refused on the hold read before reaching the plane (a11ign/a11ign#5307). The remote-sync half of #5307 (`controlPlaneCheckout`) is NOT in this change: it needs the plane's `/root/control` checkout, which nothing provisions yet (a11ign/a11ign#5306).

## 0.13.8

### Patch Changes

- 9b0bfdd: `patch.yml` names each update it installed, by title and KB, after the install (a11ign/a11ign#5308, #4405 item 1): a feature update printed only as a count of "1" could not be told from a cumulative update. No task is added to the install, the switch or the reboot; the new task is a `debug` loop over the installed entries of `win_updates`' `updates`, and prints nothing when none installed.

## 0.13.7

### Patch Changes

- a28b62d: `control-plane-fleet.ts` and `fleet-switch.ts` no longer reach `../../worker-fleet` (a11ign/a11ign#5190, follow-on to #5184 and parent #4425 done-when 3). The declarations they need (`WORKER_GROUP`, `groupPerLine`, the inventory readers `workersFromInventory`, `workerNamesFromInventory` and `portFromGroupVars`, and `DEFAULT_WORKER_PORT`) are carried verbatim in `src/worker-fleet-carried.ts`, each judged against its original in `src/worker-fleet-carried.test.ts`. Nothing the control plane runs changes behaviour.

## 0.13.6

### Patch Changes

- 0292e75: `fleet-discover.ts`, `fleet-status.ts` and `with-control-plane-fleet.ts` no longer import the core's `worker-fleet` by relative path (a11ign/a11ign#5184, found at #5183). The helpers they used (the `/health` read, the inventory group reader, the flag refusal, the health assessment and the fleet-consistency comparison) are carried in `src/worker-fleet-carried.ts`, pinned to their originals by `worker-fleet-carried.test.ts`. Revert: restore the nine `../../worker-fleet/src/` imports in the three files and delete the two new files.

## 0.13.5

### Patch Changes

- 1cc72a3: `@a11ign/control/fleet-wake` no longer imports the core's `worker-fleet` by relative path (a11ign/a11ign#5183, found at #5176). Its `/health` read and its no-flags refusal are now its own, so the module resolves outside a core checkout. Revert: restore the two `../../worker-fleet/src/` imports in `src/fleet-wake.ts`.

## 0.13.4

### Patch Changes

- 3a4f2bf: The patch-window unit runs control's own `src/fleet-playbook.ts` from control's checkout, and no longer runs the core's `scripts/lay-layer.ts` or a laid `packages/control` (a11ign/a11ign#5180, under a11ign#5087, ADR 0045 cut 8 and 9). `ansible/patch-schedule.yml` sets `patch_checkout` to `/root/control`; `ExecStartPre` keeps its `git merge --ff-only origin/main` of that checkout and drops both `lay-layer` calls; `ExecStart` runs `{{ patch_checkout }}/src/fleet-playbook.ts`. Without this, once the core's checkout follows `main` the `lay-layer` step fails quietly and the unit starts a stale copy. Revert: restore the previous `ansible/patch-schedule.yml` and run `fleet:patch-schedule` again; the unit is re-rendered on the next run.

## 0.13.3

### Patch Changes

- 7e1749c: Control declares what it deploys and starts its own commands (ADR 0045 cut 7, a11ign/a11ign#5085). `deploy-pins.json` holds the PUBLISHED worker and fleet (exact version and the `integrity` of each release's tarball) and the lab's tag, and `src/layer-pins.ts` is its one reader: no file of `src/` reads another repository's declaration any more, and `layer-checkouts.ts`, `fleet-auto-off.ts`, `qualification-run.ts`, `lab-laid-copy.ts` and `fleet-converge.ts` read the pins file instead. `fleet:deploy` and `fleet:provision` with no `--layer-ref` fetch each pinned release with `npm pack`, compare its tarball with the pinned integrity and REFUSE, naming the layer and both digests, before the control plane is touched; the guests' commits are the ones the releases' tags name, and the protocol guard reads the unpacked worker. `--layer-ref` still takes typed commits, as before. `doctor` and `worker:code` can run the fleet's bins by name from the same verified pair. `package.json` gains the 31 commands the core started from its own scripts, with paths relative to this repository, and `dependencies` stays `{}`.
  
  Gone with the laid copy: `laidControl`, `pinnedLayerTag`, `layerPinTag` and `CONTROL_LAYER` (the closure judgement of a control laid inside the core, #3914), and the walk-scope declaration of `provision-stamp-inputs.test.ts`. The core must not bump the tag it lays this package at until its `lays` includes `deploy-pins.json` (the readers refuse without it). A qualified run now pins the layers and the lab to what control declares and no longer to the sha's lockfile and manifest; `lab-laid-copy.ts` refuses a lab host laid at another tag than `deploy-pins.json`'s.

## 0.13.2

### Patch Changes

- f657348: A fleet lock whose holder died is posted on the off-fleet ledger (a11ign/a11ign#5019, #4405 item 2): a lock past its `expiresAt` with no `endedAt` gets one `fleet-lock: <operation> stale since <time>` line, posted once and not repeated, and dropped when the lock reads `none` or is taken afresh. A held lock and an ended lock are quiet; an unreadable lock is one constant `fleet-lock: unreadable` line and is never quiet, and an unread lock carries its standing line (`src/fleet-watch.ts`). Revert: drop `fleetLockTick` from `recordOffFleet` and the `fleetLock` option from `main()` in `src/fleet-watch.ts`.

## 0.13.1

### Patch Changes

- a632125: A box whose Edge updater came back is posted on the off-fleet ledger (a11ign/a11ign#5022, #4405 item 3): each box whose worker reports `edgeUpdaterGuard` as `drift` or `stale` gets one `edge-updater: <box> <state>` line, so the box is named where it appears instead of being found by a provision across the fleet. `ok`, `absent` and the `unknown` placeholder are quiet, and an asleep box's line is carried until it reads `ok` (`src/fleet-watch.ts`). Revert: drop `...edgeUpdaterLines(status)` from `offFleetLines` in `src/fleet-watch.ts`.

## 0.13.0

### Minor Changes

- 5f9ef74: `fleet-watch` starts the forward patch for the laggards once per stop-the-line incident (a11ign/a11ign#5028, #4405). `src/fleet-build-incident.ts`: when the fleet is mixed and a new incident is filed, or the standing incident has no start recorded, the watch runs `fleet:patch --apply` through the same entry the orchestrator runs, and records it in `runs/fleet-build-incident-state.json` BEFORE it runs (`running`) and AFTER (its outcome: `done`, `refused: <REFUSING line>` or `failed: exit <n>`). One comment on the incident says the outcome. A refused or failed start is never retried: the line stays stopped until the orchestrator moves the boxes or closes the incident. A reading with a fleet play running, or the fleet locked (a held or unreadable lock), starts nothing and records nothing, so the next reading asks again. A new incident whose URL carries no issue number waits one reading. Without `--post` the start is only said (`WOULD START`). Revert: make `startPatchFor` return `NO_START`; the incident still files, stops dispatch and posts its #928 line as before.

## 0.12.0

### Minor Changes

- f96c7db: A lab job that dispatches to the fleet is refused while a fleet build incident is open (a11ign/a11ign#5029, chairman ruling #4405). `lab:job` asks `openFleetBuildIncident` before it resolves a pool or wakes a box; while an `incident:fleet-build-mixed` issue is open, every catalogue job that `workerDemand` derives as fleet-dispatching exits 3 with stderr naming the incident, the laggard boxes and the target build. A read that cannot be made refuses too, saying it could not ask, so an unreadable GitHub is never read as "no incident". There is no override flag. `describe=1` and jobs with no fleet demand are not refused, and `fleet:deploy`, `fleet:provision` and `fleet:patch` are unchanged. Paths that reach boxes without `lab:job` (direct `ansible-playbook ansible/lab-job.yml`, the scheduled `capture-check` task) are not covered. Revert: delete the `buildRefusal` guard block in `runOnce` (`src/lab-job.ts`).

## 0.11.0

### Minor Changes

- aa3eabe: `fleetStatus` names the Windows build of a fleet that agrees (a11ign/a11ign#5106). The status gains `windowsBuilds`: the `windowsBuild` each reachable box reported, keyed by URL, whether or not the boxes agree (`null` for a box that answered without one; an unreachable box is not named; the `unknown` placeholder is passed through as the worker sent it). `fleetConsistency` still names a value only where boxes differ, so `reportedOnly` and `mismatches` are unchanged. `buildSpread` in `src/fleet-build-incident.ts` reads the new field instead of inferring "agreed" from the absence of a drift entry, so a fleet where EVERY box is on the placeholder (a fleet-wide restart before the first sample) is unread and an open incident stays open; the same fleet on one real build closes it. A status with no `windowsBuilds` claims nothing read. Revert: drop `windowsBuilds` from the return of `fleetStatus` and restore `readingsOf`.

## 0.10.1

### Patch Changes

- 30ba4b1: The patch window's "staged but not switched" refusal matches only an entry naming the staged media (a11ign/a11ign#5052, found at #4405). `patch_safeos_pattern` in `ansible/patch.yml` is `\$WINDOWS\.~BT` alone: `winpe\s+Yes` is on the Windows Recovery Environment entry every Windows 11 BCD carries, so the old pattern passed a box that never switched. Revert: restore `|SafeOS|winpe\s+Yes` to the pattern.

## 0.10.0

### Minor Changes

- 82ad6ce: `fleet-watch` reads the Windows build spread on every reading and files ONE stop-the-line incident (a11ign/a11ign#5026, #4405). `src/fleet-build-incident.ts`: when two reachable boxes report different `windowsBuild`s, one issue in `a11ign/a11ign` is filed, labelled `incident`, `lane:orchestrator`, `ready`, `priority` and `out-of-release`, titled `Mixed Windows build across the fleet: <n> boxes behind <target>`, naming each laggard with its build and carrying `Incident: incident:fleet-build-mixed` on a line of its own (`FLEET_BUILD_INCIDENT_LINE`; `openFleetBuildIncident()` is the one reader). The target is the HIGHEST build compared as dotted numbers, not the most common. OPEN means the line is stopped: it is not commented on again each tick, a second open one is closed as a duplicate, and it is closed with the final reading only when the fleet reads one build AND every box in the inventory was read. A `gh` that cannot be asked is `CANNOT_ASK`, never QUIET; a filed incident is ATTENTION and a line in the #928 post; without `--post` the effects are only said. Revert: drop the `buildIncident:` line in `fleet-watch.ts`'s `main()`; the watch then reads as before.

## 0.9.0

### Minor Changes

- 28e3835: `src/fleet-converge.ts`: one scripted run takes the fleet lock as operation `wake`, wakes every box, runs `deploy.yml` and `provision-role.yml` (with the `--layer-ref` pair resolved from the control plane's laid tags) and `fleet:status`, retries the two known transient causes (an `UNREACHABLE` box after a wake, and a re-enabled Edge updater) up to 3 attempts per box, and reports one result in `runs/fleet-converge-last-run.json`, on a row with `--row=<n>`. The orchestrator is woken once, only for an unknown failure or a known cause that exhausted its attempts. Without `--apply` it only reads and prints the plan (a11ign/a11ign#5023, #4405 item 5). Revert: delete the file; nothing else imports it.

## 0.8.3

### Patch Changes

- ee2411b: `fleet-watch` records, at each hourly tick, which boxes were awake and which worked, and posts the fleet's use on #928 once per UTC day: captures per box and the share of awake box-ticks that did work (a11ign#5016, part of #4405). Under 20 observed ticks it says `unknown` rather than a share.

## 0.8.2

### Patch Changes

- 0b24d42: The worker role stops and disables the Edge updater again after the Edge install and before its closing refusal (a11ign/a11ign#4948, #4405). The first provision over a box that installs Edge used to end `failed=1` at "Refuse to call this provisioned unless Edge is the pinned build and the updater is off": the installer re-registers `MicrosoftEdgeUpdateTaskMachineCore` and `MicrosoftEdgeUpdateTaskMachineUA` as it runs, after the early stop. The early pair stays before the install (a11ign#4732). Revert: delete the late pair from `edge-version.yml`; the role then reads as it does today.

## 0.8.1

### Patch Changes

- a9e7c86: The Edge-updater guard's record keeps the last re-enable (`lastReenabledAt`, `lastReenabled`) across clean runs, so a drift no longer vanishes at the next 15-minute run (a11ign#5048, part of #4405).

## 0.8.0

### Minor Changes

- c6c9dd9: `fleet:wake` takes the fleet lock for the boxes it woke, so the provision or patch typed next meets them awake (a11ign/a11ign#5030, #4405 item 2). After a wake in which at least one box ended `ready` (`woken`, `already-up` or `came-up`), the command takes `runs/fleet-lock.json` with operation `wake`, running to `now + LOCK_GRACE_MS`; with no box ready it takes none, and `wakeFleet`, the library call `lab:job` and the scripted run make, takes none. A fresh `wake` lock is a keep and not a claim: `fleet:deploy`, `fleet:provision` and `fleet:patch` end it under its holder's name and take their own instead of refusing, while a fresh lock of one of those three still refuses a different one. Cost: a box woken by `fleet:wake` and then left alone stays awake until the grace has passed. Revert: drop the `keepWokenBoxes` call in `fleet-wake.ts`'s `main`; auto-off then reads as it does today.

## 0.7.0

### Minor Changes

- ec89e5a: A lab job can ask for all ready workers or the N least loaded (a11ign/a11ign#5017, #4405 item 4): with the inventory var `lab_dispatch_balance: true`, `-e workers=ready` takes every ready box and `-e workers=<N>` the N with the fewest captures in the last 24 h, confirmed awake with `fleet-wake` before the job starts (`src/fleet-dispatch.ts`, wired in `ansible/lab-job.yml`). The option is `false` by default: `workers=ready` is then refused naming it, and `workers=<N>` keeps its meaning of the first N capturing hosts, so nothing changes until the inventory says `true`. `capture-check` is not dispatched through `lab-job.yml` and is not covered. Not reachable through `pnpm run lab:job` until `src/lab-job.ts`'s `neededWorkers` learns `ready` (outside this row's Region, named on the row); `ansible-playbook lab-job.yml` takes it directly.

## 0.6.1

### Patch Changes

- 9c5e2a2: The worker role registers `a11y-edge-updater-guard`, a SYSTEM task that at startup and every 15 minutes stops and disables every `MicrosoftEdgeUpdate*` task and the updater's services, and writes `C:\ProgramData\a11ign\edge-updater-guard.json` (`{checkedAt, reenabled}`) naming what it had to change; the closing assertion requires it to exist and be enabled (a11ign/a11ign#5015, part of #4405).

## 0.6.0

### Minor Changes

- 602bdab: Auto-off keeps every box while a fleet operation holds the fleet lock (a11ign/a11ign#5014, #4405 item 2). `fleet:deploy`, `fleet:provision` and `fleet:patch` take `runs/fleet-lock.json` on the control plane before their unit starts (`src/fleet-lock.ts`), refuse to start under a different operation's lock that has not ended, and shorten it to a 30-minute grace when their unit ends instead of clearing it, so a failed run's next attempt meets awake boxes. `fleet:auto-off` keeps every box with `fleet-lock-held` (or `fleet-lock-unreadable`) and ignores a lock past its `expiresAt`, the operation's longest run, so a crashed run cannot keep the fleet awake for ever. `sleep.yml` and the single-box plays take no lock. Revert: drop `fleetLock: readFleetLock` from `fleet-auto-off.ts`'s `main()`; auto-off then reads as before.

## 0.5.3

### Patch Changes

- 3a80e80: `ansible/patch.yml` commits a staged feature update's switch and fails a box that staged without switching (a11ign/a11ign#5002, #4979): a pass that installed an `Upgrades` item and asked for a restart runs `UsoClient.exe StartInstall`, reads `bcdedit /enum all` for a SafeOS entry, and fails the box `staged but not switched` (with the entries) before any restart. A pass with no `Upgrades` item is unchanged. Not run live: the window on worker 6 is its own VERIFY row.

## 0.5.2

### Patch Changes

- 8cec908: Carries `a11ign/a11ign` #4944 (parent #4405): `probeWorker` retries once when either endpoint fails before it counts a box unreachable, so `fleet:patch` no longer refuses a fleet it could reach on one `socket hang up` (a11ign#4937's live run refused two boxes that answer in 11 ms).

## 0.5.1

### Patch Changes

- 0dff746: The fleet's Edge pin follows forward to `155.0.4283.45` (a11ign/a11ign#4939, from #4732), and the role stops the Edge updater BEFORE it fetches, refuses or installs, so a box that stops at the Edge step can no longer drift. Workers 7, 8 and 9 had Edge move to 154 and then 155 on its own because the updater tasks sat after "Install it": Chromium's MSI declined the 152 pin while logging success, `--rename-chrome-exe` threw, and the role stopped before the tasks that disable the updater. `worker_edge_version`, `worker_edge_msi_url` and `worker_edge_msi_sha256` move to the highest Stable x64 MSI `edgeupdates.microsoft.com` publishes (published 2026-10-08T18:58Z); `worker_edge_allow_downgrade` stays `false`. `provisionRevision` hashes `defaults/main.yml` and `edge-version.yml`, so every box reads provisioned-stale until `fleet:provision` runs, which is the live window and its own VERIFY row.
  
  `src/fleet-layer/edge-updater-before-install.test.ts` pins the order, with the same assertion shown failing on the file with the blocks put back. `edge-pin-parity.test.ts` gains `BOOTSTRAP_LAG`: the bootstrap lives in screenreader-fleet and is laid at the core's pinned tag, which still reads `152.0.4191.66`, so the test accepts that one whole earlier pin and fails the moment the bootstrap carries the role's pin, so the allowance cannot outlive its reason. The bootstrap itself is not changed here.

## 0.5.0

### Minor Changes

- e34331a: `fleet:patch` and the scheduled patch window hand `patch.yml` the fleet's target (a11ign/a11ign#4905, the caller half of #4897 under #4405): a box below the fleet's highest build is brought up to it, a feature update included, and no longer left behind. The wrapper names the boxes on the fleet's highest `/health` build, reads `CurrentBuild.UBR` and `DisplayVersion` from them in one read-only ad hoc `win_shell`, and passes `-e patch_target_release=<NNHn> -e patch_target_build=<build>.<UBR>`. `/health` carries only `<major>.<minor>.<CurrentBuild>`, so the UBR and the release name cannot come from it; there is no build-to-release table. Where no target can be read it passes neither and the plan says why: the play as it was. The dry run prints the target it would pass. With a target, the time the command watches the unit is the larger of four hours and 2.5 hours (the play's 7200 s reboot ceiling plus 1800 s, derived, not measured) per box under the top build, because the next scheduled attempt stops a unit still running.

## 0.4.0

### Minor Changes

- 6e019e8: The patch window brings a box below the fleet's target build up to it, a feature update included (a11ign/a11ign#4897, under #4405, chairman amendment a11ign#4795: "a box below the target is patched, never excluded"). `ansible/patch.yml` takes `patch_target_release` (a release name such as `25H2`) and `patch_target_build` (`<CurrentBuild>.<UBR>`), both read from the fleet by the caller and both empty by default. With a target the window lifts the feature deferral, writes `TargetReleaseVersion`, `TargetReleaseVersionInfo` and `ProductVersion`, adds `Upgrades` to the categories and gives the reboot a longer timeout; every one of those is restored or removed in the `always`, and the removal is read back. Each box's last task fails it, by worker number, when its build is below the target or cannot be read. With no target the play is what it was.
  
  Two things the caller does not do yet: no wrapper (`fleet:patch`, the patch-window timer) reads the target from the fleet and passes `-e`, so the window as scheduled still runs without one; and nothing has run the `Upgrades` path on a box (the live window is its own VERIFY row). `ansible/roles/worker/defaults/main.yml` is deliberately untouched: it is hashed into `provisionRevision`, and these values belong to the window, not to what is provisioned.

## 0.3.9

### Patch Changes

- 4118fe1: The lab's `explain-feature` job no longer hands `explain_feature.py` a literal `--` (a11ign/a11ign#4866, found at #4858). Its `argv` in `ansible/lab-job.yml` was `... scorer:explain-feature -- --subtype ... --feature ...`; the lab's pnpm forwards the `--` to the script, where argparse reads it as the end of options, so both flags arrived as positionals and the job exited 2 with `the following arguments are required: --subtype, --feature`. The flags now follow the script name, and `src/fleet-layer/lab-job.test.ts` fails if a `--` returns after `scorer:explain-feature`.
  
  The other jobs in the file that put a `--` after a `pnpm run` script (`promote:gated` twice, `rules:real-pages`, `corpus:backup`, `training:capture:fresh`) are not touched: whether each target script tolerates it was not read. The file is a host copy's source, so the lab keeps dispatching the old argv until `orchestrator` lays this one.

## 0.3.8

### Patch Changes

- 700c319: `lab:job --qualify-sha` refuses a `gate-stability` launch whose sha pins a lab tag that does not hold the script this copy of `lab-job.yml` runs, BEFORE `pending` is posted (a11ign/a11ign#4863). It asks the sha's own `layers.json` for the lab tag, fetches that tag one commit deep and reads its tree, so a lab older than the playbook (`stability-gate.mjs` only, against a playbook that runs `stability-gate.ts`) leaves no `failure` for the release to read as a regression.

## 0.3.7

### Patch Changes

- c2b8419: The lab's `shortcuts` job no longer hands the audit a literal `--` (a11ign/a11ign#4844, found at #4552). Its `argv` in `ansible/lab-job.yml` was `... scorer:shortcuts -- --model ... --data ... --no-baseline`; the lab's pnpm forwards the `--` to `audit-scorer-shortcuts.py`, where argparse reads it as the end of options and refused every flag after it (`unrecognized arguments: -- --model ...`, exit 2), so the job could never pass. The flags now follow the script name, and `src/fleet-layer/lab-job.test.ts` fails if a `--` returns after `scorer:shortcuts`.
  
  The five other jobs in the file that put a `--` after a `pnpm run` script (`promote:gated` twice, `rules:real-pages`, `scorer:explain-feature`, `corpus:backup`, `training:capture:fresh`) are not touched: whether each target script tolerates it was not read. The file is a host copy's source, so the lab keeps dispatching the old argv until `orchestrator` lays this one.

## 0.3.6

### Patch Changes

- dc0b21a: `ansible/lab-job.yml` names the lab's scripts by their `.ts` paths (a11ign/a11ign#4796, step 3 of #4551): `build-realism-tier`, `calibrate-abstention`, `gate-probe-order`, `axe-calibration`, `lab-inventory`, `stability-gate` (the `stability` and `gate-stability` jobs), `corpus-prune-orphans`, `fleet-hours` and `evidence-check`. The seven that ran under `/usr/bin/node` now run under `lab_tsx`, the runner five other jobs on the same lab host already use, so no job depends on a Node the lab host may not have: the lab's `.mjs` names are one-release shims that stop on the `.ts` import under the distro's Node 22, and are deleted by a11ign/a11ign#4798.
  
  `ci.yml`'s `CORE_REF` moves to the merge of a11ign/a11ign#4820 (#4797), whose `layers.json` pins lab v0.1.28, the first tag that holds those nine `.ts` entries. `lab-job.test.ts` discovers the dispatching gates among the `.ts` files (importing `gates/dispatch.ts`) and reads `axe-calibration.ts`'s exit codes from the `.ts`; both read the `.mjs` shims before, which would have made the `--local` guard match nothing.

## 0.3.5

### Patch Changes

- d19fda5: Control follows the lab's `.ts` renames (a11ign/a11ign#4786, step 3 of #4519). `src/post-qualification-status.ts` names `../../lab/src/gates/qualification-status.ts` in its import and its two `Outcome` / `StatusPayload` type references, where it named `.mjs`; and `ansible/lab-job.yml`'s `capture-check` job runs `packages/lab/src/harnesses/capture-check.ts` (lab v0.1.27 keeps the `.mjs` as a one-release shim that THROWS, so a job still naming it would have failed at run time). The tests that read the five other renamed lab files (`assert-action-report`, `capture-check`, `capture-fixtures`, `occurrence-verdict-stability`, `page-identity-rate`) name `.ts` too, and `capture-body-owner.test.ts`'s discovery of capture clients matches `.ts` as well as `.mjs`.
  
  A control tree is now only as good as the core laid beside it: `ci.yml`'s `CORE_REF` moves to the merge of a11ign/a11ign#4803, whose `layers.json` pins `lab` at v0.1.27 (it named a core that lays v0.1.24, which holds only the `.mjs`). That core has deleted its own `evidence/src/source-text`, `guards/src/{tree-wide-guard,local-import-closure}` and `scripts/test-support/git-sandbox` in favour of `@a11ign/toolchain/lib/*`, so the six test files that imported them by relative path import the toolchain's copies. The tag this change makes is the one a11ign/a11ign#4787 pins.

## 0.3.4

### Patch Changes

- fcab118: `fleet-watch` no longer exits QUIET when the control host's auto-off refusal could not be read (a11ign/a11ign#4734, #4714's shape one reader over). `readRefusalOrSay` answers a refusal, `null` (read, refused nothing) or `UNREAD`, and `exitCodeFor` makes an unread refusal `CANNOT_ASK` unless something else is ATTENTION.

## 0.3.3

### Patch Changes

- 69390d0: `fleet-watch`'s hourly tick takes the `control-unit-drift` reading (#4714). A control-plane unit that `differs` from the repository's copy, or is `missing-on-host`, is ATTENTION: one `unit-drift: <unit> <kind>` line, posted once and cleared when the unit is re-installed. `not-shipped` is printed and never raised. A host that cannot be read is said on stderr, carries the last lines, and exits `CANNOT_ASK` rather than QUIET. A stale `a11y-fleet-auto-off.service` naming `lay-layer.mjs` failed 316 ticks behind a `-`-prefixed pre-step with nothing on a clock to see it.

## 0.3.2

### Patch Changes

- 41366ef: `fleet:deploy`'s protocol guard reads `src/protocol-version.ts`, the name `screenreader-worker` v0.9.0 ships, and still accepts `protocol-version.mjs` for older layer tags (#4708). It refused "the worker layer is not checked out" with a full clone present.

## 0.3.1

### Patch Changes

- 3cc11f3: A test now fails when any script `a11y-fleet-auto-off.service` runs is absent from the core the package is laid into. The follow-main step's `-` prefix hid `Cannot find module` on every firing from a11ign/a11ign#4268 (which renamed `scripts/lay-layer.mjs` to `.ts`) until the unit was repointed, so a move of a layer pin was not followed in one tick; the test is what would have caught it (#4571).

## 0.3.0

### Minor Changes

- 090712a: `fleet:patch` (`fleet-playbook.ts --playbook=patch.yml`) is the patch window as a command (a11ign/a11ign#4446, under #4405): dry (`--check`) unless `--apply`, behind the link and hold gates, refusing a busy box, a box that cannot be asked, a `Fleet-hold-until:` in the future, and a `--limit` naming more than one box without `--apply`. A completed `--apply` writes `runs/fleet-patch-last-run.json` (`{"lastRunAt": <epoch ms>}`), the file `fleet-watch` reads. `ansible/patch-schedule.yml` installs `a11y-fleet-patch-window.{service,timer}`: the unit passes `--apply --scheduled`, takes its window from playbook variables (`patch_window_days` 28, retry, weekday, hours), retries a refusal each day, and on the last day prints `fleet-health: patch-window-missed` and fails. `a11y-fleet-auto-off` now keeps boxes powered while `patch` runs.

## 0.2.1

### Patch Changes

- 0744d71: Control imports the fleet layer's `.ts` (a11ign/a11ign#4516, for #4514): `@a11ign/screenreader-fleet` 0.6.0 ships its modules as `.ts` and no `.mjs`, so the 82 `../../worker-fleet/src/<f>.mjs` specifiers in 39 files of `src/` (18 distinct fleet modules) name `.ts` now, and so do the three bare file names the tests compare against (`fleet-auto-off.test.ts`'s `FLEET_FILE`, `fleet-scripts.test.ts`'s self-exclusion, `worker-url.test.ts`'s client exclusion). A control tree is now only as good as the fleet laid beside it: it needs a core whose lockfile pins `@a11ign/screenreader-fleet` at 0.6.0 or later, and `ci.yml`'s `CORE_REF` has to move to one (it names a core that lays 0.5.3). The tag this change makes is the one the core pins in #4514.
  
  The other layers moved to `.ts` too (nvda-worker 0.9.0, the core's `scripts/`), and control follows them: the tests that read the worker's source read the laid layer through `layerSourceDir("nvda-worker")` (the npm package ships `dist/` only), `fleet:auto-off`'s remedy and its unit name `node scripts/lay-layer.ts`, and `layers.json` is read at the core root. The runtime reader `layerCodeVersion` resolves a layer's `code-version.ts` first and falls back to `code-version.mjs`, in one helper (`layerHasherFile`), pinned by a fixture each; the fallback exists only for this row's transition and is not a convention to copy.

## 0.2.0

### Minor Changes

- 1bac8d9: `ansible/patch.yml` is the patch window (a11ign/a11ign#4445, under #4405): for each worker, one at a time, it refuses a busy box, lifts the quality-update deferral, installs the pending quality updates with `win_updates` (`reboot: false`), reboots only a box that installed something and Windows asked, restores `worker_update_deferral_policy` from the role in an `always` and reads it back, then reads `CurrentBuild.UBR`. A closing play fails when the readable boxes are on more than one build and names the odd ones; a box that cannot be read is `unreadable`, not a mismatch. Not run live: the first run is row E's.

## 0.1.20

### Patch Changes

- a1836ad: `fleet:watch` posts a box that is off the fleet's Windows build or display mode on #928 before capture day (a11ign/a11ign#4447, under #4405): one line per odd box, `<box>: build <b> (fleet <f>)` or `<box>: display <d> (fleet <p>)`, read off the `mismatches` and `reportedOnly` drift `fleetStatus` already returns. The fleet's value is the modal one among reachable boxes; a tie (which is all that fewer than three disagreeing boxes can be) raises `fleet-split: <values>` instead of naming a value nobody holds, an unreachable box is never counted, and the `unknown` a worker reports before its first sample is not a reading. It raises `patch-window-missed` when the last patch run (`runs/fleet-patch-last-run.json` on the control host, written by `fleet:patch`, #4446) is older than 28 days; no run on record is not a miss. Lines already posted are kept in `runs/fleet-off-fleet-state.json`, not `fleet-watch-state.json`, because agent-org reads every key of that file as a non-ready worker name; a box that returns to the fleet's value is dropped, an unreachable box's entry is carried, and a dry run (no `--post`) does not write the ledger. `watch()` is unchanged; `watchFleet()` returns the stuck workers and the new lines.

## 0.1.19

### Patch Changes

- ebdc3ce: #4441: the display mode is re-asserted and read back at every logon. `tasks.yml` registers `a11y-display-mode-logon`, a logon-triggered `interactive_token` task that runs `set-display-mode.ps1` with `worker_display_mode`'s width and height and exits with the read-back's verdict; `display.yml`'s provision-time task is unchanged, and the report task prints the new task's registration.

## 0.1.18

### Patch Changes

- 0feadd1: Windows quality updates are deferred 30 days on every worker (a11ign/a11ign#4438, under #4405): `worker_update_deferral_policy` gains `DeferQualityUpdates` = 1 and `DeferQualityUpdatesPeriodInDays` = 30, Windows Update for Business's documented ceiling, beside the two feature-update values, so the patch window is the only thing that moves a box's build inside a month. The comment that called quality updates "deliberately left unrestricted" is rewritten, and `update-deferral-policy.test.ts` pins the two values, the 30-day ceiling and the absence of that sentence. `provision.yml` already reads the whole list back; it lands on the fleet at the next `fleet:provision`.

## 0.1.17

### Patch Changes

- a73e796: `layerPinTag` returns the tag a layer's repository really made (a11ign/a11ign #4363): `v<semver>` from the package's first flat version (`screenreader-worker` 0.3.0, `screenreader-fleet` 0.5.3), `@a11ign/<package>@<version>` before it, the rule of `scripts/lay-layer.mjs`'s `releaseTag`. `lab:job --qualify-sha` asked `git ls-remote` for `@a11ign/screenreader-worker@0.5.0`, which the remote never held, so it refused every sha pinning a flat-tagged layer; and `fleet:auto-off`'s stale-checkout guard compared a laid layer's `.layer-ref` (`v0.5.3`) with the scoped form, so it read a current tree as stale.

## 0.1.16

### Patch Changes

- f665921: Control's last twenty-one `.mjs` are TypeScript (a11ign/a11ign#4341, following #4268): converted by `@a11ign/toolchain`'s `js-to-ts` script, its residue (`@typedef`s, casts, untyped parameters) typed by hand, and the `.mjs` baseline lowered from 21 to 0. Every unit, task and argv that runs one now names the loader that resolves on its box: the two control-plane units (`a11y-fleet-auto-off`, `a11y-gate-heartbeat`) and `deploy.yml` and the worker `bespoke.yml` run `/usr/bin/node --import /opt/a11y-tsx/node_modules/tsx/dist/esm/index.mjs`, the lab's argvs (`lab-status.yml`, `lab_laid_copy_check`) run `lab_tsx`, and `inventory-install.yml` (the operator's machine) runs the core checkout's `tsx`. `control-host-install.yml` now asserts `/opt/a11y-tsx` is installed (it does not install it: ADR 0012, `orchestrator` owns the install, #4292), and `control-runs-under-tsx.test.ts` pins each spelling.

## 0.1.15

### Patch Changes

- 5c9aa1d: Control's rstest config and `control-unit-drift` are TypeScript (a11ign/a11ign#4268, the pilot of ADR 0043's conversion): converted by `@a11ign/toolchain`'s `js-to-ts` script, the one residue (three `@typedef`s) fixed by hand, and the `.mjs` baseline lowered from 23 to 21. The other twenty-one `.mjs` stay: each is named by a deployed unit, an Ansible task or a core `package.json` script, or is imported by one, and the host's Node has no type stripping, so a `.mjs` importing a `.ts` would not start.

## 0.1.14

### Patch Changes

- eee448f: The package is the repository's root (a11ign/a11ign#4217): `src/`, `ansible/`, `layers.json` and `CLAUDE.md` moved up from `packages/control/`, the private `control-workspace` shell and `pnpm-workspace.yaml` are gone, the root manifest is `@a11ign/control`, and the two READMEs are one. `@a11ign/toolchain` is bumped to ^0.1.5, the release that carries `layout-check`, and `ci.yml` runs it in the job `gate` waits for. Nothing the control plane runs moves: every `packages/control/...` the code names is the path the package is LAID at in the core's checkout (`/root/a11y-witness/packages/control`), and the next row changes how the core lays it. This is the first tag cut from the flat layout.
- 8269e08: `lab:fetch` can return `calibration-judgments` (`runs/abstention/calibration-judgments.json`), the calibration sweep's per-page findings with their quoted evidence (a11ign/a11ign#4293, #4241).

## 0.1.13

### Patch Changes

- 389c657: Control counts its `.js`/`.mjs`/`.cjs` source against a committed baseline (a11ign/a11ign #4265, the adoption half of #4243). `@a11ign/toolchain` is bumped to ^0.1.4, the release that carries `./mjs-ratchet`, and `scripts/mjs-ratchet.test.ts` calls `checkMjsRatchet` against `mjs-ratchet.baseline.json` at the repository root: 23 files today (22 under `packages/control/src/`, plus `scripts/rstest/rstest.config.mjs`), no exceptions. A new `.mjs` fails and is named; a drop passes and says the baseline can be lowered. No workflow file is edited: the test is under `scripts/`, which `pnpm test` already runs (it cannot live under `packages/control/`: CI resolves the core's older toolchain pin there).

## 0.1.12

### Patch Changes

- b550b9c: A guest's layer move accepts a pin that is only a tag (a11ign/a11ign #4158, #4107's chain). `layer-checkouts.yml` fetched heads, checked out `main` and ran `merge --ff-only <pin>`, so a release commit that no branch holds (`screenreader-worker` `v0.4.0`, `@a11ign/screenreader-fleet@0.5.1`) was "not something we can merge", while the control plane's check (#4150) refuses `main`'s tip in its place. The task now fetches tags (`git fetch --quiet --tags origin`) and checks the pin out detached (`checkout --detach <pin>`), as the core's and the lab's moves do. The dirt report and discard and the assertion that HEAD equals the pin are unchanged.

## 0.1.11

### Patch Changes

- 36aa51b: `fleet:deploy --layer-ref` reaches the playbook on a control plane that holds a layer laid rather than cloned, and can pin a release whose commit is only a tag (a11ign/a11ign #4150, #4107's chain). A LAID layer (`.layer-ref` beside `src/`, no `.git`) is accepted when the commit its tag names on the layer's remote is the pin, and refused, naming the layer, the `.layer-ref` and the pin, when it is not; a path with neither shape still refuses. A CLONED layer's move now fetches tags (`git fetch --quiet --tags origin`), so a version commit that no branch holds is a commit the control plane has. The refusal no longer sends the operator to `bootstrap-control-plane.sh`, and the comment that said nothing lays on the control plane is corrected.

## 0.1.10

### Patch Changes

- 8d07c65: `lab:job --qualify-sha` refuses a `gate-stability` launch with no `-e worker=<n>` BEFORE `pending` is posted, so a launch the playbook would refuse leaves no `qualification` status on the sha (a stray `failure` stays counted by the release's regression read, #3988).

## 0.1.9

### Patch Changes

- 97f9906: control releases through `a11ign/toolchain`'s shared per-merge workflow (`kind: tag`), and the version and `CHANGELOG.md` now live at the repository root (`control-workspace`), which is the one private package that workflow tags. The tag is still `v<version>`, numbered on from `v0.1.8`; nothing a consumer lays (`src`, `ansible`, `CLAUDE.md`, `README.md`) changes. Row: a11ign/a11ign#3960.

## 0.1.8

### Patch Changes

- dbdddbc: The control plane's follow-main step (`a11y-fleet-auto-off.service`) lays `control` after it lays `screenreader-fleet`, so a move of `pinned.control.tag` in `layers.json` is followed in one tick and fleet auto-off no longer refuses `stale-checkout` until somebody lays it by hand (#3976).

## 0.1.7

### Patch Changes

- 85b3e96: The gate heartbeat reads the chairman's file in the shape it really has. `telegram-chairman` is `{"chatId":<n>,"userId":<n>,"pairedAt":"<iso>"}`, not a bare number, and the first install sent that whole object as `chat_id`: the unit saw the outage (`stale (last tick 10 min old)`) and Telegram answered HTTP 400, so nothing reached the chairman. A bare number still reads; JSON with no numeric `chatId` is `no route`, naming the file. Row: a11ign/a11ign#3851.

## 0.1.6

### Patch Changes

- ca90bf1: `CLAUDE.md` documents `pnpm run lab:status -e job=…` and `pnpm run lab:stop -e job=…` without the `--`: pnpm 10 forwards a literal `--` to `ansible-playbook`, which reads it as the end of its options (`the playbook: -e could not be found`). Row: a11ign/a11ign#3924.

## 0.1.5

### Patch Changes

- f80468c: `lab:job --qualify-sha` supplies `layer_refs` itself (a11ign/a11ign #3920): each layer with its own repository is pinned at the commit its tag names on its remote, the tag being the one the sha's own `pnpm-lock.yaml` pins, and a tag the remote lacks is a refusal naming the layer, the tag and the remote before anything is posted. And `lab-layer-checkouts.yml` no longer refuses, before the install that lays it, a layer the pull has just removed.

## 0.1.4

### Patch Changes

- 01dc1b7: Syncs `packages/control` to `a11ign/a11ign` `2135079a0`, taken immediately before the delete (a11ign/a11ign#3506): `macsByHost` accepts a same-line comment (#3918), a lab job refuses a host with no laid `packages/lab` through the new `lab-laid-copy` (symlink-resolving entry guard, `run-job.yml` guard and its `a11y_lab.yml` variable, #3833), and `lab:job` drops the package manager's leading `--` (#3919).

## 0.1.3

### Patch Changes

- 295ece7: Syncs `packages/control` to `a11ign/a11ign` `50adf137b`, taken immediately before the delete (a11ign/a11ign#3506): the gate heartbeat (`gate-heartbeat.mjs` with its playbook and two unit files), `fleet:auto-off` judging a laid control against `pinned.control` (#3914) and its refusal clock (`since`, #3859), the auto-off mirror test, and the lab's layer declaration (`pinned.lab`, #3505).

## 0.1.2

### Patch Changes

- b5bd7e5: Carries `a11ign/a11ign` #3837 (#3289): the qualification-status poster uses the host's ambient `gh` and has no token file, and `lab:job` gains `--qualify-sha` (new `qualification-run.mjs`).

## 0.1.1

### Patch Changes

- 7a0cf6e: Synced to `a11ign/a11ign` `eae7806ca`: five commits that touched `packages/control` there after `v0.1.0` was copied (#3534, #3447, #3761, #3504). The tag's layer declaration now has the `screenreader-fleet` layer, `layer-checkouts` is an export, and the 27 tests #3504 relocated (`src/fleet-layer/`) are here.

## 0.1.0

First release from its own repository. `packages/control` moved out of `a11ign/a11ign` with its history (375 commits, internal addresses redacted from every file and commit message), and releases itself from here: a merge carrying a changeset is tagged `v<version>` with a GitHub Release.
