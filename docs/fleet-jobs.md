# The fleet job service

Fleet work is a job you submit, not a script you run in your own shell. A job is named by its **job ID**, runs in a service on the control plane, and goes on when you exit, crash or sleep. You follow it by ID: `status`, `wait` (which always ends), `cancel`, and the results by `fetch`. A11-243 built it; [`docs/adr/0002`](adr/0002-fleet-jobs-are-reached-over-the-control-planes-ssh.md) says why it is reached over ssh and not over HTTP.

## Using it, from the agents host

```bash
set -a; . ~/.config/a11ign/fleet.env; set +a      # how this host reaches the control plane (the `fleet` command also reads this file itself)
pnpm run fleet -- capture submit --pages pages.json --boxes 3 --passes 2 --label A11-243 --probe tables,typing,dialog
# fj-20261025T085815Z-315a1b                      <- the job ID, printed at once; write it in your outcome and end your turn
pnpm run fleet -- job status fj-20261025T085815Z-315a1b          # or --json
pnpm run fleet -- job wait   fj-20261025T085815Z-315a1b --timeout 30m
pnpm run fleet -- job fetch  fj-20261025T085815Z-315a1b --to ./captures     # results/ -> ./captures/<id>/
pnpm run fleet -- job cancel fj-20261025T085815Z-315a1b
pnpm run fleet -- job list --label A11-243
```

`--pages` takes a file (a JSON list of URLs or `{ "url" }`, `capture_fleet.py`'s `{ "sample": [{ "url" }] }`, or one URL per line) or URLs, and may be given more than once. `--boxes` is a number of boxes (the least loaded that are ready, woken), `ready` (every ready box), or box names separated by commas. A page job for a number of boxes, or for two or more named ones, starts on the ones that are free (see below); `--all-at-once "<why>"` makes it wait for all of them, and `--same-box-as <job>` puts each page on the box that read it in another job (both below). `--passes N` captures every page N times, each pass on a different box. `--steps` and `--probe tables,typing,dialog` are the options the current scripts take; `--body-json <file>` merges any other field of the worker's `/capture` body (the window size, say), so a new worker option needs no change here. `--freeze <freeze.json>` copies a `make_freeze.py` reference into the job; its commit and `namedAt` go in the manifest, and a freeze named in the future is refused. `--label` is required: the ticket key.

### What a submit refuses before it makes a job (A11-1160)

- **A page that cannot be captured.** Each address is asked once. One that answers 400 or above, or does not answer within 5 s, is refused, and the message names every such address and what it answered. `--allow-unreachable` submits them anyway, for a page that is meant to fail.
- **Pages this host serves, while it is losing connections** (A11-1241). Where a page's host is this machine (a loopback name or address, or one of its own), 20 new connections to `github.com:443` are made first, each waited for at most 5 s. One that fails or takes 1 s or more refuses the submit, and no option skips it. Live pages are not checked.
- **A field the worker would ignore.** A `--body-json` field that the job's worker release does not take is refused with its name and the version. The list is the release's own (`dist/request-fields.mjs`): the trial's, or the pinned release's without a trial. A release that gives no list is said to be unknown on stderr, and the job goes on. `reuseBrowser` and `reuseScreenReader` are taken and change nothing. The bodies of a `--cases` file are not checked.

### A job starts on the boxes that are free (A11-1065)

A **flexible job** is a page job (a trial job too) that names two or more boxes or asks for a count (one included, A11-1114). It starts as soon as **one** of them is free, and takes each other box when that box comes free. It is not one with `--all-at-once`, `--every-box`, `--each-box`, `--idle-before`, cases or a facts read: those start as before, when they have every box. `--all-at-once` is refused beside `--boxes ready`, which names no number to wait for. `--all-at-once` takes its reason as text and is refused without one (the refusal names `--same-box-as`); the status shows it, and a job stored before this says no reason was given. It is only for a proof about the whole set of boxes. It is about booking the boxes together, as jobs did before: a named box that does not wake is still left out (`--every-box` fails the job instead), and a count starts on what it can get when no other job holds a box it could use (one left with fewer boxes than `--passes` is under the next paragraph). `ready` starts on what is ready and takes no box later.

**A job short of boxes for its passes waits (A11-1166).** This is a job that takes its boxes together and names none: `ready`, or an all-at-once count. It **fails** only when the boxes it could ever use are fewer than its `--passes`: the unparked boxes, and for a `--trial` job the unparked ones that carry its release. Otherwise a `ready` job (not `--each-box` or `--idle-before`) that finds too few ready boxes asks again for a count equal to its passes, which wakes sleeping boxes to make it up. It wakes no other box, none when enough are ready, and none when too few are unheld and fit for that to help. A woken box that does not come up does not count. A job still short stays `queued` and takes no box. While a box it could use is leased, reserved by a job ahead or on a worker trial there is no time limit; with none of those it fails after 2 h, naming the reason.

- **A joining box** is woken and checked as at a start. It takes unsent pages from the box with the most, until the two differ by at most one, and never a second pass of a page it has. A page already sent does not move. A box that joins parked, drifting, on trial, failing the trial check or not waking is in `dropped` with its reason, and the job no longer waits for it. `manifest.json` gives a box that joined a `joinedAt`, and its versions are those read then.
- **Two passes of a page never share a box**, which is what makes the self-agreement report a comparison: the gate itself does not check which box a pass came from. A two-pass job with one box captures pass 1 and holds pass 2 back as **unplaced captures** until another box joins. Only when no other box can come (each was had or dropped, or a count job found none it could use for 2 h while nothing held one and it had nothing to send) do two passes share a box, with a line in `notes`. **So pass 2 can run long after pass 1**: a measurement that needs them close together is submitted with `--all-at-once "<why>"`.
- **The job asks for no more boxes than it has unsent pages for**, and leaves the queue for the rest once it has none. A box whose pages are all done is let go while the job still waits.
- **A count job** that is given fewer boxes than it asked for looks again every 15 s at the free boxes it could not use. It does not hold those against a job behind it, until one of them is next booked.
- **A box that leaves** such a job while it waits hands its pages on, and a pass that no other box is free of waits for the box to come. A job whose last box leaves goes on waiting.

**Where it stands.** `submit` prints the job ID first and alone on stdout. It then asks for the status every 2 s for at most 10 s, until the job runs, and prints one line on stderr, which never changes the exit code:

```
running on 9 of 10 boxes; waits for a11y-worker-15, held by fleet-jobs:fj-...
running on 10 of 10 boxes
queued on 0 of 10 boxes, place 3 of 9; waits for a11y-worker-15, held by fleet-jobs:fj-...
queued on 0 of 10 boxes, place 1 of 1; its boxes are being woken and checked
submitted, but its state could not be read: <reason>; ask with fleet job status <id>
```

**Idle boxes.** `job list` keeps its rows and, when boxes are idle while jobs wait, adds on stderr which and why (`--json` on stdout is the same list). An idle box is one in the inventory under no `capture` or `maintain` lease; a running job that still wants boxes counts as waiting. It asks no box anything, so a box that is busy or warming is not told apart from a ready one:

```
9 boxes are idle while 1 job waits: a11y-worker-6, ...
fj-... (A11-1052) needs all 10 of its boxes at once and waits for a11y-worker-15, held by fleet-jobs:fj-...
1 box is idle and no waiting job can use it: a11y-worker-9 (the waiting jobs name other boxes)
a11y-worker-9 is idle and out of capture: <why it is parked, off the manifest or on a trial>
```

A job that is **first in line** for an idle box and has not taken it is named as such: the service wakes and checks a box before it takes it. With no idle box or no job waiting, `list` adds nothing. A ledger, inventory, drift or trial record that cannot be read is said in one line, and the jobs are still listed.

`job status` of a running job that waits adds `waits for: <boxes>, held by <holders>`, and `30 captures wait for another box` while some are unplaced (`--json`: `awaiting`, `null` when it waits for none, and `unplaced`). Its estimated finish is then unknown.

### The same box for the same page as another job (A11-1119)

```bash
first=$(fleet capture submit --pages pages.json --boxes 10 --passes 3 --label A11-1) && fleet capture submit --pages pages.json --same-box-as "$first" --body-json other.json --label A11-1
```

The job named is the **source** and the job that names it the **follower**. The captures a job has on one box are its **share**. A follower is how two jobs are compared: pass k of a page is read on the same box in both, and no box waits for another box.

- A follower's capture is placed when the source's capture of the same page and pass has ended, on the box that made it, and once that box has no capture left to do for the source. A capture that failed on its box in the source was still that box's.
- A follower holds a box only while it has a capture there, so the source can take the box back for a late page, and the follower takes it again after. If the source loses a box while its follower is on the others, the source waits for them.
- **Pages, passes and boxes come from the source.** `--boxes`, `--cases`, `--all-at-once`, `--every-box`, `--each-box` and `--idle-before` are refused beside `--same-box-as`. `--pages` may name some of the source's pages; `--passes` is the source's unless fewer are asked for. `--body-json`, `--steps`, `--probe`, `--trial` and `--freeze` are the follower's own. The source may be queued, running, done or a follower itself; a source of cases, a facts read, an `--each-box` job or one that ended with nothing captured is refused.
- **A page moves only when its box is lost**: either job dropped it, or the source ended without sending that capture. It goes to the follower's box with the least to do that has no other pass of the page (sharing one only when there is no other). `job status` prints one `not on the same box:` line for each, and `--json` and the manifest carry them as `moved`.
- A refused, slow or foreign-window capture stays on its box and is tried again there. A follower does not give up on a box while its source runs; once the source has ended, a box that cannot be had for 2 h is dropped and its pages move. With no box left the job fails.
- A follower is `queued` until it takes its first box. Its place names the boxes it still wants, so no younger job takes one between the two shares. Before a source that asked for a count has started, it names none, and its estimated start is unknown.

### Idle first, and each box (A11-1002)

- **`--idle-before <minutes>`** (a whole number from 1 to 60): the job takes its boxes, reads each one's `/health` once as it does at any start, and then sends them **nothing** (`/health` included) for that long before its first capture. The wait is part of the job: it is `running`, so its lease is renewed, no other job or scheduled `maintain` gets the boxes, and auto-off keeps them. A box with no capture to do is let go before the idle. Cancelling while it idles sends nothing and frees the boxes. The idle comes **once**, before the job's first captures; a box's later pages follow one another without a gap, so **a proof uses one page**. It works for a job of pages, a trial job and a job of cases; `fleet job recapture` does not carry it over. Other tools' read-only `/health` polls go on, as during any capture.
- **`--each-box`**: every page is captured once on **each** of the job's boxes (`2 pages` on `--boxes 3` is 6 records). The pass number is the box: `<page>-<hash>.p2.json` is the same box for every page. A page **never moves** to another box: what a lost box had not captured is a failed record that names the box, and the other boxes go on. Refused with `--passes` (the boxes are the passes) and with `--cases` (a group is held to one box). It works with a count, `ready`, names (with `--every-box` to insist on all of them) and `--trial`. A count that gets fewer boxes runs on those it got. With two or more boxes the job gets a self-agreement report.

`fleet job status` of a job that is idling prints `idling: a11y-worker-6, a11y-worker-7, a11y-worker-8 until <time> (10 min; nothing is sent to them)`, and `--json` carries `idle: { boxes, minutes, from, until }` (`null` otherwise). `manifest.json` keeps `idle: { minutes, from, until }` and `eachBox: true` for good; a job without the options has neither field. Neither option wakes a box: neither option wakes a box for `ready` (A11-1166), and a count and a named box are woken as for any job.

#### Prove a fault that needs an idle box

```bash
fleet capture submit --pages <one page's URL> --boxes 3 --each-box --idle-before 10 --label <ticket key>
fleet job status <id>      # says `idling: <boxes> until <time>`; if it does not, cancel the job: the control plane is older than the option
```

Then declare one `fleetJob` wait and end the turn. Afterwards read the manifest's `idle` and one record a box.

- `--boxes 3` takes boxes that are already up. Sleeping boxes are asked for by name.
- Each box proves one page.
- A capture is an idle proof only if its `startedAt` is at or after `until`, it has no `bounces`, and its `note` does not say it was re-captured after a restart. In the last two cases the box had already been sent a capture.

### A box that does not wake is dropped by name (A11-834)

A box the job was given is woken before it starts. A silent box is sent a magic packet, and another about every 20 to 37 s for as long as it says nothing at all, until it answers or 300 s have passed. A box that answers anything, a refusal included, is up and is sent no more.

A box that still does not come up is **left out, and the job runs on the rest**. Its pages move to the other boxes, keeping a page's passes apart where they can; a job with fewer boxes left than passes still runs, with a note that two passes of a page can share a box (in the manifest's `notes`; a `selfAgreement` over such passes is not a comparison across boxes). A group moves whole. A group a re-capture pinned to the dead box is not moved: its cases are failed records that name the box. The job **fails** only when no named box is left (a count or `ready` job with no box stays queued as before), or when it was submitted with `--every-box`.

**How it is reported.** The job is `done`, and each dropped box is in the job's `dropped` list, naming the box and what was seen, never its address:

```
dropped a11y-worker-16: did not come up when woken: 15 packets sent and NOTHING ANSWERED within the deadline (...) — ... -- wake proof dropped: auto-off keeps it on until a wake proves it
```

`fleet job status` prints it (`--json` carries `dropped: [{ box, reason }]`), `fleet job wait` prints it when the job ends `done`, and `results/manifest.json` carries the same list. **Read it before using the results**: a job that ran short is still `done`.

`fleet capture submit --every-box`, with `--boxes` naming the boxes, is for a job that means nothing without all of them, such as a gate: one box that does not wake fails the job with `did not come up when woken: ...`, and nothing is captured. It is refused beside a count or `ready`, which name no set of boxes. It covers the start of the job only; a box that leaves mid-job behaves as without it.

### `wait` always ends

`--timeout` is required (`90s`, `30m`, `2h`; at most 24h). There is no default and no unbounded form.

| Exit | Meaning |
| --- | --- |
| 0 | the job is done (failed captures are records; their number is printed) |
| 1 | the job failed; the reason is printed |
| 3 | the job was cancelled |
| 124 | the timeout ran out: the progress per box, what is left and when the service was last reached are printed, and the job goes on |
| 2 | usage, an unknown job, or a service that could not be reached at the start |

`wait` polls every 15 s, one ssh round trip each, and holds no stream open. A poll that fails is tried again until the deadline; a poll is given no more time than the deadline leaves.

### Booking: every job leases its boxes, so jobs queue and never collide (A11-244)

A box does one capture at a time (the worker refuses a second with `429`), so a job **leases** its boxes before it starts and lets them go when it ends. The leases are one ledger on the control plane, `/var/lib/a11y-fleet-leases/ledger.json` (a versioned JSON file under a pid-checked mutex, [`docs/adr/0003`](adr/0003-fleet-leases-are-a-control-plane-ledger.md)), which every taker of a box reads and writes: this service, the hourly drift check, the daily freeze and the idle power-off (see "Scheduled work" below). The code is `src/fleet-leases/`. A *lease* is not screenreader-fleet's `leaseWorker`, which starts a local VM and puts it back.

```bash
pnpm run fleet -- job status fj-20261025T085815Z-315a1b
# fj-20261025T085815Z-315a1b  queued  label A11-244
# place: 1 of 2
# estimated start: 2026-10-25T09:47:00.000Z        <- or: unknown (fleet-jobs:fj-... has no expected end)
# waiting on: fleet-jobs:fj-20261025T084412Z-9c0d11
pnpm run fleet -- lease list [--json]              # who holds which boxes, and the queue in the order it is served
```

- **`lease list --json` also says of each box whether it can be used** (A11-1088): `boxes` has one row `{ box, out, trial }` for each inventory box, in inventory order. `trial` is the owner in the box's trial record, or null. `out` is null for a box that is working, and otherwise the first of these that applies, in words: parked; unreachable at the last sweep (`unreachableSince` in `/var/lib/a11y-fleet-sweep/since.json`); off the manifest in the drift record, which is left out for a box with a trial record. A box that auto-off switched off is not out: the sweep's finding that it is unreachable does not count while it is asleep (below), nor once it has been woken since that sweep, and it does count when the asleep rule's records cannot be read. A leased box is not out either: its lease is in `leases`. When the inventory, the drift record, the trial records or the sweep record cannot be read (a sweep that has never run included), `boxes` is null and `boxesUnread` says why; `leases` and `queue` are answered all the same.
- **A job that cannot get its boxes waits in the queue**, `queued`, and `job status` shows its **place**, its **estimated start** and who it **waits on** (`--json` carries `queue: { place, of, estimatedStart, estimateReason, waitingOn }`). When the start is unknown because no box the job can use is known to come free, one line under it says why each box is left out, as `a11y-worker-6 is left out: off the manifest: Worker code is ..., the manifest wants ...` (`queue.leftOut`: `[{ box, reason }]`; when the records cannot be read, one line says so and `queue.leftOutUnread` holds why). A queued job that has no box also names the idle trial boxes it could use and who holds them (A11-1159, "Keeping a trial box you are not using" below). The estimate is worked out from the leases' expected ends and the service's last 20 completed captures (⌈captures ÷ boxes⌉ × the mean capture, where a page job's captures are its pages × passes and a case job's are its cases). Where an input is missing it says `unknown` and why; it never guesses.
- **Fair use.** Jobs are served in the order they were submitted: a box goes to the **oldest waiting job that can use it**, and a job holds up only the boxes it can use (A11-1114). A job that names boxes reserves only those boxes against the jobs behind it, and a `--same-box-as` job reserves the boxes it still wants. A job for a number of boxes, or `ready`, reserves every box except those it **cannot use**, held ones included. All-or-nothing jobs (`--all-at-once`, `--each-box`, `--idle-before`, `ready`, cases) do so too, so a large job is never starved by a stream of small ones.
  - **What it cannot use** comes from the records: a parked box, one on the drift record, one on a worker trial (for a `--trial` job: every box no record says carries its release). A flexible job also cannot use a free box its last look did not get (not ready, busy, warming), until that box is next booked, and a running one the boxes it has had. An all-or-nothing job never gives up a box that is only not ready.
  - **It is kept right while the job waits.** `submit` writes it as the job joins the queue, and the service works it out again for every waiting job before it reads any job's turn and again before it takes boxes, so a box that is put back is reserved at once by the oldest job that can use it. Records that cannot be read leave it as it was, and a job that has none reserves every box.
  - A `ready` or count job (one with no `--trial`) that finds no box it may use (every box held, drifting or on another ticket's trial, or not ready) waits in the queue: it fails only after 2 h with no box, and the failure names the last reason (A11-766). A `ready` job waiting for a box on a trial has no such limit (A11-1166). A job that names a box on the drift record, or a trial job that no box carries the release for, still fails at start. The queue keeps its order across a restart, because a job queues at its own submission time.
  - **Waits on** names only who is in the way of a box the job could use: the holders of those boxes, and the jobs ahead that may use them.
- **A job holds no box longer than its own work, plus a grace period.** A box whose pages are all done is released at once, while the job goes on with the others; the job's lease is released when it ends, whether done, failed or cancelled (a graceful stop is not an end: the next start takes the same lease again). While a job runs, the service renews its lease (and a queued job's place) every 30 s. A lease that is not renewed lapses **5 minutes** after the last renewal, so a holder that dies frees its boxes within the grace and never later. A normal restart is back well inside it.
- **A box leaving the fleet mid-job hands its pages on.** A box leaves when three captures in a row fail on it (a 5xx or no answer that the page did not cause; a fault that may be the page's counts only when another box captured the page, see below), when two in a row are refused or time out (see below), or when the hourly drift record (`runs/fleet-drift.json`) lists a current, not-carried difference for it. The pages it had not yet sent move to the boxes that are left (`reassign`, keeping a page's passes on different boxes where it can), the box is in the manifest's `dropped` with its reason, and its lease is released once the capture still on it, if any, has ended. Only when no box is left are the pages failed, each as a record `<box> left the fleet: <why>`, and a job whose every box has left fails, naming each. A drift record that exists but cannot be read (not JSON, no list of differences) is not read as "no box differs": a job that has not started stays queued until it can be read, and a running job loses no box on a guess. A record that does not exist (the hourly check has not run yet) reads as no difference known. A box the drift record lists is not offered to a new job, and a job that names one fails at start, naming the box and the difference (a drift can last for days, so waiting would be for ever).
- **A ledger nobody can read holds every box.** A file that is not JSON, or of a version this code does not know (the ledger is written from `/root/fleet-jobs` and `/root/control`, which can be on different refs), is read as every box held: nothing is taken, nothing is written over it, and the reason is logged. A missing file is a first run and reads as empty.

A capture that fails is a **record** (`status`, and the error in `capture`), as `q3/fleet_capture.mjs` writes it, and the job goes on. A job is `failed` only when it cannot finish: no box is left, or its files cannot be read.

### Trial: a candidate worker release on every ready box (A11-673, A11-699, A11-732)

The manifest says which worker release the fleet runs, and [`docs/adr/0001`](adr/0001-the-fleet-is-frozen-between-deliberate-upgrades.md) refused a per-box exception in it. A **trial** is therefore a choice made for one run, on the command line, and `deploy-pins.json` is never edited for it. A trial has a lifecycle: it goes to every ready box, it has an owner, and it ends with the boxes back on one commit.

```bash
# put the candidate on EVERY READY BOX in one call (they deploy side by side); --owner is the ticket the trial is for; the core commit is the one whose lockfile resolves the release
pnpm run fleet:deploy -- --trial=nvda-worker@0.19.0 --trial-core=<full core sha> --owner=A11-732 --allow-protocol-change
# a subset needs an explicit --limit, and prints WARNING: trial on <n> of <m> ready boxes; left out: <names>
pnpm run fleet:deploy -- --limit=a11y-worker-6,a11y-worker-7 --trial=nvda-worker@0.19.0 --trial-core=<full core sha> --owner=A11-732 --allow-protocol-change
# a job that may capture on the boxes the deploy reported as deployed, and on nothing else (--boxes takes names, a count or ready)
pnpm run fleet -- capture submit --pages pages.json --boxes ready --passes 2 --trial nvda-worker@0.19.0 --label A11-732
# a release whose guidepup brings ANOTHER NVDA than deploy-pins.json names says so on both commands (--trial-nvda, A11-813)
pnpm run fleet:deploy -- --trial=nvda-worker@<version> --trial-core=<full core sha> --trial-nvda=<NVDA version> --owner=<ticket> --allow-protocol-change
pnpm run fleet -- capture submit --pages pages.json --boxes ready --trial nvda-worker@<version> --trial-nvda <NVDA version> --label <ticket>
# put them back on the manifest: a deploy with no --trial (it converges a box that is ahead of, or diverged from, the manifest's core)
pnpm run fleet:deploy -- --allow-protocol-change
```

- **A dropped connection is asked again (A11-1072).** The play runs on the control plane and outlives the command that follows it. A state or journal read that loses the connection (ssh exit 255, or a read with no answer in 60 s) is repeated every 5 s until the follow's own deadline, and for at least 2 minutes. If the control plane stays unread the command exits `4` and says so; the play was not stopped and may have finished. The put-back's records are retried the same way, for 2 minutes.
- **`pnpm run fleet:deploy -- --record-put-back [--limit=<boxes>]` records a finished put-back without deploying again.** Use it when the command that started a deploy without `--trial` ended before it cleared the trial records (it lost the connection, or its terminal was closed), so `fleet:status` still lists `TRIAL` for boxes that serve the manifest's code. It reads the run's unit on the control plane, takes each box's read-back from that run's journal, clears the records of the boxes read back and re-takes the drift record. With `--limit` it records the latest run on each box named. Without it, one finished put-back is recorded, and with several it refuses and prints the command for each. It starts no play, changes no box and leaves the fleet lock alone. A record newer than the run is never cleared. `--limit` is the only flag it takes.
  - **It refuses, changes nothing and exits `2`** while the play is still running, when the control plane holds no finished run (the next `deploy.yml` run replaces it, and a restart of the control plane loses it), when the last run was a trial, and for a run started by an older command, which did not mark its unit.
  - **It exits `0`** when every box in the run's recap was read back, also when no record was left to clear, so it may be run twice. It exits `1` when a box was not read back (the others are still recorded), the journal holds no `PLAY RECAP`, the trials file is unreadable, or the control plane could not be asked.

- **A trial that captures with our NVDA is one command,** `fleet:own-nvda -- --trial=... --own-nvda-run=<run id>` ("Our NVDA on named boxes", below), which puts the worker and then the add-on on under one lease. An add-on build the release refuses fails a `fleet:deploy` of its own, naming both builds (A11-1060).
- **Every ready box is the default (A11-732).** With no `--limit` the deploy reads `fleet:status`'s own reading once and takes the boxes that are `ready`. It prints the boxes it chose, and each box it left out with its state (`busy`, `warming`, `unreachable`); no ready box at all is a refusal naming each state. There is no cap on the number of boxes.
- **`--owner=<ticket key>` is required.** Before the play starts, one record per box the trial names (`{ box, owner, release, code, core, startedAt }`) is written to `/var/lib/a11y-fleet-trials/trials.json` on the control plane (`src/fleet-trials.ts`). A dropped box keeps its record until a put-back reads it back.
- **The deploy books its boxes first (A11-983).** See "Deploys side by side" below for the order. A trial takes no box that another ticket's own NVDA is recorded on. With no `--limit` a leased box is left out as `left out: <box> (leased by <holder>)`, and a `--limit` that names it exits 2 with nothing started. If the lease is refused or the records cannot be written, nothing is started. If the control plane says the unit did not start, or the start is refused because a play runs on one of the boxes, the records are put back as they were and the lease is released. If ssh itself failed, the lease is left to lapse and the records are kept. A put-back (a `deploy.yml` run without `--trial`) removes the record of each box whose worker was read back serving the manifest's code, so a partial put-back leaves exactly the boxes still on trial. A box the play reached and did not read back (another box's failure ends the play for all of them) is named as `NOT read back`. It then re-takes the drift record (A11-951): when at least one box was read back it starts `a11y-fleet-drift.service` on the control plane and says what the new record holds for those boxes, so a record taken during the trial does not keep refusing them. A re-take that fails is said (`NOT re-taken`) and leaves the deploy's exit status alone. The check skips a box under a `maintain` lease and carries its last reading, so a deploy under a caller's `--lease` cannot re-read its boxes: **whoever lets that lease go starts the re-read** (A11-1166). `fleet:own-nvda --put-back` and the program that ends an idle trial do so themselves; after your own `--lease` deploy, run `systemctl start a11y-fleet-drift.service` on the control plane once the lease is released.
- **`fleet:status` names every trial and every orphaned one.** `TRIAL <box>: <release> for <owner> since <startedAt>`; and `TRIAL ORPHANED <box>: <owner> has had no fleet job for <duration>; put it back with pnpm run fleet:deploy` once the owner has had no fleet job (under its ticket key) queued, running or ended for more than 2 h and the trial is older than that. When the job service cannot be read the line says `owner unread`, never owned. `--json` carries `trials: [{ box, owner, release, startedAt, owned, unownedSince }]`. Exit codes are unchanged.
- **A put-back converges, it does not roll back (A11-732).** `ansible/tasks/converge-checkout.yml` moves a guest's core checkout to the commit it was told to be on, with the same commands for every deploy (`checkout --detach <sha>`, `branch --force main`, `checkout main`, then a read-back of HEAD), so a box always ends on the core's `main`, whatever branch the control checkout is on (A11-948). The move is allowed when the target is ahead of the box; when it is not (the manifest's core is an ancestor of the trial core, or the box diverged), only to the manifest's pin or the tip of a branch on the core's origin, and never from a HEAD that no origin ref holds. A box whose local `main` holds commits that exist nowhere else is refused. It prints `<box>: converging <old> -> <new> (manifest pin | branch tip <name>)`. `--trial-core` is held to the same rule before any box is touched. `reset-checkout.yml` stays the purge-only play.
- **The boxes deploy side by side, and a box that fails is dropped (A11-699).** `ansible/deploy.yml` has no `serial` and `forks = 20`, so every box under `--limit` runs at once. A deploy without `--trial` stops for every box when one fails, because a manifest deploy that lets the others finish leaves the fleet on two code versions. A trial cannot do that (its boxes are already off the manifest and out of every other job's pool), so its play (the second play of `deploy.yml`) takes a failed box out of the remaining tasks and the others carry on. The deploy then prints one line per box (`deployed nvda-worker@<v> (code <code>)`, or `DROPPED: <why>`: busy, unreachable, a failed read-back, or no PLAY RECAP line) and ends with `trial on N of M boxes; submit with --boxes <the deployed boxes>`. It exits `0` when every box took the release, `6` when some were dropped and at least one took it (carry on with the list it printed, and re-run the deploy for the dropped box when it is free), and Ansible's own non-zero status when none did. Pass only the deployed list to `fleet capture submit --boxes`, and put back every box named in `--limit`: a dropped box may be half-deployed.
- **The job** names its boxes (`--boxes <a>,<b>`, a count, or `ready`: the pool is every box that serves the trial's code and is otherwise on the manifest). It may start on, and keep, a named box whose only difference from the manifest is the worker code, and only when that box's `/health.code` is the trial release's own code (the answer of its `dist/code-version.mjs`, read by the service when the job is submitted). A box that differs in Windows, Edge or NVDA, or serves any other code, fails the job at start. Its `manifest.json` and `fleet job status --json` carry `trial: { layer, package, version, code }`.
- **A trial may carry an NVDA version, by `--trial-nvda` only (A11-813).** `fleet:deploy --trial ... --trial-nvda=<version>` runs the role's `nvda.yml` with that version in place of the manifest's before the worker restarts: it installs that NVDA beside the old one, which stays, so a put-back downloads nothing. It refuses a candidate whose guidepup brings another NVDA. A job with `--trial-nvda` accepts a box whose only differences from the manifest are the worker code and NVDA, and only when the box's own `/health` names that NVDA; `trial` then also carries `nvda`. Without the flag nothing changes.
- **A job without `--trial` is given no box with a trial record (A11-983).** The job service reads the records itself, so this does not wait for the hourly drift check: a count or `ready` job leaves the box out, a job that names it fails with `<box> is on <owner>'s trial of <release> since <time>; put it back with pnpm run fleet:deploy` (while the deploy's lease is held it waits, `queued`), and a running job leaves a box that has gained a record. Records that cannot be read keep a job queued. A facts job reads the box as before. The hourly drift check and `fleet:status` still report a trial box as off the manifest.

#### Keeping a trial box you are not using

A ticket that holds a box on its trial and has no job for it may be asked to give it up, when another ticket waits for a box (A11-1092). The message names the box, how long it has been idle and who waits, for example:

```
a11y-worker-10, on your trial (A11-1050), has been idle since 2026-12-28T14:30:00.000Z (42 min), and A11-1046 waits for a box. If within 10 minutes of this message you submit no job for the box and do not keep it, your trial on it may be ended and the box put back to production. To keep it: fleet trial keep a11y-worker-10 --label A11-1050 --for 1h --reason "<why you need it>"
```

There are two ways to answer, and either one keeps the box:

```bash
fleet capture submit --pages pages.json --boxes a11y-worker-10 --label A11-1050 --trial nvda-worker@<version>   # a job for the box
fleet trial keep a11y-worker-10 --label A11-1050 --for 2h --reason "a second pass after the report"            # or say why, and for how long
```

- **A job for the box** is one that names it, or a queued job of yours that would be given it: a `--trial` job of the same release that asks for a count or `ready`. A job for another box does not answer.
- **`keep` needs `--reason` (one line, at most 200 characters) and `--for`, at most 8 hours.** Keep the box again as often as you need it. When the time has passed and the box is still idle and wanted, you are asked again and have 10 new minutes. Only the ticket in the box's trial record may keep it.
- **The 10 minutes start when you were told,** not when the question was opened: a message that was not delivered costs no box. After them the trial on that one box may be ended by the ordinary way back to production (`fleet:deploy` without `--trial`), one box at a time.
- **A box is never asked for while** a capture runs on it, a queued job names it, or a `capture` or `maintain` lease holds it. Free boxes are counted first, and only as many idle boxes are asked for as the waiting tickets lack.
- **You are told once per box while it stays idle and wanted.** A box that comes free elsewhere for a moment does not restart your 10 minutes, and nothing is ended while one is free. When the last wait you were asked for ends, the question is closed.
- **To give a box back early** do not wait to be asked: `pnpm run fleet:deploy -- --limit=a11y-worker-10 --allow-protocol-change`, or, for a box that also carries our NVDA, `pnpm run fleet:own-nvda -- --put-back --owner=A11-1050 --limit=a11y-worker-10 --allow-protocol-change`.

**How a trial is ended.** A program on the agents host (`src/fleet-trial-waits/end-idle.ts`, once a minute) asks the control machine for one overdue box. The control machine takes a `maintain` lease on it and then reads the jobs again: a job for the box that came in meanwhile keeps it. The program runs `pnpm run fleet:deploy -- --limit=<box> --allow-protocol-change`, and `fleet status` shows the box as `ending`. The next box is only booked once this one is reported. A deploy of named boxes asks only about the boxes it names (A11-1175), and wakes the box it is putting back (A11-1163), so a box that is off elsewhere does not refuse it. A play it did not see end is reported to nobody, and the box stays booked until the lease lapses.

- **Refused before the play started** (another play is running, the checkout is behind or ahead of the control machine, a gate refused): no box was changed. The status shows why, and it is tried again, after any other overdue box.
- **Failed after the play started**, or the program was cut off and the box still has its trial record: `could not be ended`, with the reason, and it is **not** tried again for that box, because somebody has to look. Put it back by hand with `pnpm run fleet:deploy -- --limit=<box>` once the cause is gone. One known cause is a trial build of our NVDA that the production release refuses: `own-nvda.yml` takes it off, and the program never runs that, because it can reboot the box.

**Live since 2026-12-29 02:12:31 UTC** (A11-1096): the timer is installed on the agents host, and the board there registers waits from release v0.500.12 (running since 02:10:56 UTC).

**Installing the timer** (the Owner, on the agents host, once `~/.atomaut/fleet-cli` holds the program): `ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/fleet-trial-ends-schedule.yml`; the same with `-e fleet_trial_ends_timer=absent` takes it away. It holds no GitHub login, so `fleet:deploy` reads the fleet holds without a credential.

**The figures** `a11y_fleet_trial_box_idle_seconds{box}`, `a11y_fleet_trial_boxes_idle_while_ticket_waits`, `a11y_fleet_tickets_waiting_for_box` and `a11y_fleet_trial_idle_minutes_while_job_waits` are on The boxes dashboard. They name no ticket: who waits is in `fleet status` and `fleet trial idle`.

**What a wait is.** A ticket that needs a box and finds none free says so, and says it again while it waits: a wait that is not refreshed for 5 minutes lapses. The board does this once a minute for a run that waits for boxes (`fleetBoxes`), types each question into the holder's pane, and says `told` only after the pane took it. A holder with no live run is not told, so its 10 minutes do not start and its trial is not ended. `fleet status` and `pnpm run fleet:status` add to each idle trial box's `TRIAL` line how long it has been idle, who waits, and how the question to its holder stands; `--json` carries `idleSince`, `waiting`, `ask` (`none`, `not told yet`, `told <time>`, `ending`, `could not be ended`), `keptUntil` and `keptReason`.

```bash
fleet trial wait --label A11-1046 --boxes 1          # or --box a11y-worker-4,a11y-worker-5; answers the free boxes and each question nobody was told yet
fleet trial wait --label A11-1046 --stop             # the wait is over
fleet trial told ta-1a2b3c4d                         # whoever delivered a question: its 10 minutes start now
fleet trial keep a11y-worker-10 --label A11-1050 --for 1h --reason "<why>"
fleet trial idle                                     # read only: the idle trial boxes, who waits, each question and the history of 30 days
```

Each takes `--json`. The record is `/var/lib/a11y-fleet-trials/waits.json` on the control plane. When it, or the trials, leases, jobs, inventory, drift or sweep records cannot be read, nobody is asked and nothing is ended, and `fleet trial idle` says which.

**When a queued job has no box, the holder is told, and nothing is ended (A11-1159).** A run that waits for its own queued job registers no wait, so nobody is asked for it. A **notice** covers this. A job has no box when it is queued, is in line, captures pages or cases without `--trial`, names no boxes, and fewer boxes are free for it than it needs to start (one, or its whole count with `--all-at-once`, `--every-box`, `--each-box`, `--idle-before` or cases). When such a job could use a trial box of another ticket that is working, not kept and idle for more than 10 minutes, the box's holder has one notice, which names every such box and every such job:

```
Idle on your trial (A11-1046): a11y-worker-10 (29 min), a11y-worker-14 (29 min). Job fj-20261230T082416Z-3d00ad (A11-1158) is queued and has no box it can use. If you are done with these boxes, put them back, in a checkout of control: pnpm run fleet:deploy -- --limit=a11y-worker-10,a11y-worker-14 --allow-protocol-change. A box that is asleep is woken first: pnpm run fleet:wake -- a11y-worker-10 a11y-worker-14. Nothing is put back unless you do it. If you still need one: fleet trial keep <box> --label A11-1046 --for 1h --reason "<why>"
```

- **A notice is not an ask.** It ends nothing, however long it goes unanswered. An ask (above) is only for a ticket that registered a wait, and a box with an open ask is in no notice.
- **You are told once per idle spell of a box.** The spell ends when the box is used, its trial ends or is replaced, or you keep it. A box that goes idle later gets a notice of its own.
- **Who hands it out.** `fleet trial notices` answers every notice nobody was told, and `fleet trial wait` hands them out beside its asks. Whoever delivers one says `fleet trial told tn-1a2b3c4d`. A holder with no live run is not told, and the status says `not told yet`.
- **Where it shows.** `fleet job status` of the queued job says `idle on a trial, so not for this job: a11y-worker-10, a11y-worker-14 (A11-1046, idle 19 min); only A11-1046 puts them back` from the first idle minute (`--json`: `queue.idleTrials`, or `queue.idleTrialsUnread` with why it cannot be told). `fleet status` puts the waiting jobs and `not told yet` or `told <time>` after the box's idle minutes. `fleet trial idle` lists the starved jobs, the notices and their history of 30 days.

```bash
fleet trial notices                                  # one pass, then every notice nobody was told yet
```

### Deploys side by side (A11-1094)

Two deploys of **different boxes** run at the same time. [`docs/adr/0006`](adr/0006-a-deploy-is-kept-apart-by-its-boxes-leases.md) records why.

```bash
pnpm run fleet:deploy -- --limit=a11y-worker-7 --allow-protocol-change                # refused at once if a box is held
pnpm run fleet:deploy -- --limit=a11y-worker-7 --wait 30 --allow-protocol-change      # waits up to 30 minutes for it
pnpm run fleet:deploy -- --limit=a11y-worker-7 --lease=<id> --allow-protocol-change   # under a maintain lease you already hold
```

| A run | Books | Is refused while |
| --- | --- | --- |
| `deploy.yml` with `--limit=<boxes>`, trial or put-back, and `own-nvda.yml` (which waits only under `--lease`) | an exclusive `maintain` lease on every box, all or none, and a claim on them in the fleet lock | a box is leased or claimed, a play runs on one of them, or a run over the whole fleet holds the lock |
| a whole-fleet `deploy.yml`, `provision-role.yml`, `patch.yml`, `recover.yml` (also with `--limit`) | a claim on the fleet | any deploy of named boxes runs or holds its claim |

- **The order** is the lease, the claim, the wake, the checkout on the control machine, the trial records, the unit. Each refusal undoes what was taken before it. When the play ends, the claim is ended and the lease released. Where ssh failed and a play may be running, both are left to lapse.
- **A named box that is off is woken** (A11-1163): each box `--limit` names that does not answer (asleep, off or unknown) and is not parked, by `fleet:wake` on the control machine, under the lease. A box that does not come up refuses the run by name (exit 2): no record, no checkout, no play. One named with `--allow-offline` is tried too, and the run goes on without it. A box that is not named is never woken, and a run of named boxes is not refused for it (A11-1175): the layer-2 gate asks only about the named ones, unless `--limit` holds a name that is not an inventory worker. A run over the whole fleet leaves parked boxes out by itself (A11-1180) and still refuses until `--allow-offline` names each other off box, which leaves that box out of the run. With boxes to wake, the protocol check is asked after the wake. `--preflight` wakes nothing and says which boxes the run will wake.
- **A stopped deploy** (SIGTERM or SIGINT) exits 143 or 130. Before its play has started it undoes what it took: the records, the claim, the lease, its place in the lease queue. Once the play has started, the play is left to finish, and a detached unit on the control machine (`a11y-lease-release-*`) releases the lease when no play runs on the boxes. A caller's `--lease` is never released. `fleet:own-nvda` passes the signal to the play that runs, starts no other, and releases its lease the same way.
- **Each deploy of named boxes has its own unit**, `a11y-fleet-deploy-<run id>`; a whole-fleet deploy is `a11y-fleet-deploy`. Whatever looks for a running deploy looks for both. The command prints the unit, and `box given <time>, deploy started <time> (<n> s)`.
- **Never wait on `is-active`.** The units are started with `--remain-after-exit`, so an ended one still says `active`. A play is over when its `SubState` is no longer `running` (and its `MainPID` is 0), or its lease has been released.
- **`--wait <minutes>`** (1 to 240; `deploy.yml`, and `own-nvda.yml` under `--lease`, which `fleet:own-nvda` uses for its second play and waits 10 minutes). With `--limit` the command waits in the lease queue, so it keeps its turn behind earlier jobs, and starts when the boxes are released. Over the whole fleet it puts in a waiting claim, which keeps new deploys of named boxes out, and starts when the last one has ended. At the deadline it exits 2, naming what is in the way, and leaves no queue entry, lease, claim or record.
- **`--lease=<id>`** (with `--limit`) runs under the caller's own live `maintain` lease, which must cover every box. The deploy renews it and never releases it. Its drift re-read does not reach the leased boxes: see "A put-back" above (A11-1166).
- **The one checkout.** It is not moved, and nothing is installed into it, while a play runs. A deploy from another commit starts beside a running play when no file a play reads differs (the checkout stays where it is, and the command says so). Otherwise it waits (`--wait`) or is refused, naming the files.

**Read on the real fleet, 2026-12-28 (A11-1097).** Two trial deploys of `a11y-worker-6` and `a11y-worker-7` (`nvda-worker@0.30.7`, core `2a283506`, the pins of that day), both commands started at `23:48:12.719Z` from a checkout at `55c4b043`. **The two runs overlapped** (the two units ran together for 103 s), and **both waits were under 60 s** (24 s and 25 s).

| Box | Unit on the control machine | Unit started | Unit ended |
| --- | --- | --- | --- |
| `a11y-worker-6` | `a11y-fleet-deploy-my7xhvc1-3803128` | `2026-12-28 23:49:19 UTC` | `2026-12-28 23:51:03 UTC` (success) |
| `a11y-worker-7` | `a11y-fleet-deploy-my7xhvdo-3803126` | `2026-12-28 23:49:20 UTC` | `2026-12-28 23:51:10 UTC` (success) |

```text
a11y-worker-6:   box given 2026-12-28T23:48:54.562Z, deploy started 2026-12-28T23:49:19.000Z (24 s)
a11y-worker-7:   box given 2026-12-28T23:48:54.683Z, deploy started 2026-12-28T23:49:20.000Z (25 s)
```

The wait is counted from "box given", so the checks before the lease (about 42 s from the command's start here, read on two machines' clocks) are not in it. A first pair, without `--allow-offline`, was refused before any unit started (the parked boxes 2 to 5 did not answer), so it is no reading. Both boxes were then put back with one deploy without `--trial`, which read each back on the manifest.

### Stopping a hung play (A11-1248)

A deploy that hangs keeps its unit, and a second run on its boxes is refused. `pnpm run fleet:stop -e unit=<unit>` ends it, with the unit the refusal prints (`a11y-fleet-deploy-<run id>` for named boxes). It touches no lease: a command still watching exits 7 and gives its hold back, and otherwise the hold lapses (`ansible/README.md`).

### Our NVDA on named boxes (A11-814, A11-1094, A11-1134)

Every box has the build `ansible/files/own-nvda.json` names (A11-933): a deploy without `--trial` and provisioning install it (`ansible/tasks/install-own-nvda.yml`), and a deploy fails on a box without it. They read the build from `/var/lib/a11y/own-nvda` on the control machine. After a pull request moves the pin, and before the deploy, put it there with `pnpm run fleet:own-nvda -- --fetch-pinned`, on a machine that has `gh`. Until then a deploy refuses and changes nothing.

The commands below are for a trial's build. A trial worker and our add-on go on with one command and come off with one:

```bash
pnpm run fleet:own-nvda -- --owner=<ticket> --limit=<boxes> --trial=nvda-worker@<version> --trial-core=<sha> --own-nvda-run=<run id> --allow-protocol-change
pnpm run fleet:own-nvda -- --put-back --owner=<ticket> --limit=<boxes> --allow-protocol-change
```

The add-on alone:

```bash
pnpm run fleet:own-nvda -- --owner=<ticket> --limit=<boxes>                        # the pinned build
pnpm run fleet:own-nvda -- --owner=<ticket> --limit=<boxes> --own-nvda-run=<run>   # the build of a run of a11ign/nvda-speech-stream
pnpm run fleet:own-nvda -- --owner=<ticket> --limit=<boxes> --own-nvda-pin=<json>  # a build pinned by hand: the fields of ansible/files/own-nvda.json
pnpm run fleet:own-nvda -- --off --owner=<ticket> --limit=<boxes>                  # the ticket's build off, the pinned one back
```

- **A put-on, in order:** what the command line shows to be wrong; one `maintain` lease on every box; the build, on the control machine and hashed there; both plays' gates (`--preflight`, which changes nothing); `deploy.yml --trial`, then `own-nvda.yml`, both under the lease. It refuses a box that is leased or recorded for another ticket (naming the holder), silent or busy. A gate that refuses releases the lease and removes a folder this run made. A fleet claim another run takes between the two plays is waited for up to 10 minutes and then refused.
- **A put-back, in order:** lease, both gates, the manifest's worker (`deploy.yml`), the pinned build of our NVDA, then the ticket's folder on the control machine is removed, then the lease is released and the drift record is read again for the boxes (A11-1166; also after a play that failed, not while one may still run, and not under `--lease`). The worker goes first, so a box whose trial worker no longer answers can still be put back. A play that does not succeed ends with each box, what is still on it (read from its trial record) and the command that finishes, with the flags this run was given.
- **Which commit runs** is under [the commit a trial command runs from](#the-commit-a-trial-command-runs-from-a11-1154).
- **Parked boxes need no flag** and are not woken or touched: a `deploy.yml` of named boxes leaves a parked box outside them alone and says so. A named box that is off and not parked is woken (A11-1163); one that is off and not named holds nothing (A11-1175). A refusal and `fleet:status` say of a silent parked box that it is parked and not to wake it. A parked box cannot be named for a trial or for our NVDA. `fleet:provision`, `fleet:patch` and a `deploy.yml` over the whole fleet leave parked boxes out too and need no flag (A11-1180).
- **Where builds are kept.** A run by this command keeps its copy in `/var/lib/a11y/own-nvda-trials/<ticket>/<run id>/` (the two files and `vars.json`). A build counts as held only where its hashes are known and both files match them: the pinned build in `/var/lib/a11y/own-nvda`, the ticket's folder, or `/var/lib/a11y/own-nvda-<run id>/` with its `vars.json`. Otherwise the command fetches the run's artifact on the machine it runs on (which needs `gh`), checks GitHub's digest and copies it over. `--off` and `--put-back` remove the ticket's own folder, unless a box record of the ticket still names an add-on or another lease of it is live. Folders made by hand are never removed.
- **A build the trial release does not list** is a warning when it was named (`--own-nvda-run`, `--own-nvda-pin`) and a refusal for the pinned build.

The build is written into the box's trial record, so `fleet:status` says `TRIAL <box>: our NVDA <build> for <owner>`. A `fleet:deploy` without `--trial` keeps the record of our NVDA; `--off` removes it once the play has put the pinned build back. Our NVDA alone does not take the box from fleet jobs: guidepup's NVDA is untouched, and a job asks for ours by name.

### The commit a trial command runs from (A11-1154)

**A worker needs no branch of `control`.** This holds for `fleet:own-nvda` in its four modes, `fleet:deploy --trial` and `fleet:deploy --limit`, the idle end of a trial included, with `--preflight` too. A whole-fleet `fleet:deploy`, `fleet:provision` and `fleet:patch` run from the copy they are typed in, as before.

| the copy the command is typed in (`HEAD`, or the `--ref` named) | what runs |
|---|---|
| no commit beyond `origin/main`, nothing uncommitted | the commit `/root/control` is on, which the command prints. `/root/control` is not moved |
| commits of its own, pushed under that branch | the control machine is put on that branch, and its follower takes it off again when the run has ended ([what `/root/control` waits for](control-copies.md#rootcontrol)) |
| commits of its own that are not on origin | refused |
| uncommitted changes: a tracked file, or an untracked one under `src/` or `ansible/` (but not `ansible/inventory.yml`) | refused, naming the files |

**The program and the plays are of one commit**, because the command reads the pins, the protocol number and the plays' variables from its own tree. When the copy is on another commit than the control machine, the command runs from a temporary worktree of that commit, on the machine it was typed on, and removes it at the end. It links the copy's `node_modules` when the lockfiles are equal, and installs otherwise. A commit that origin does not have is refused by name; one that is not on `main` is run with a warning; one from before A11-1154 takes the old route.

**A merge into `control` between the two plays of a command does not stop the second.** Each play asks which commit the control machine is on, so the second goes on from the new one. It is safe because a play takes nothing from the play before it but what is on the box, the lease and the trial record, none of which is in the checkout. Within a play, the program and the playbooks are of one commit, or differ in no file a play reads: the run never moves the checkout, and when it has moved in such a file before the unit starts, the run gives back what it took and starts again from the newer commit, for up to 10 minutes. The two plays are not pinned to one commit, since that would hold the follower off `/root/control` for as long as both take.

If the merge between the plays moved the deploy pins, the box holds the worker released when its deploy ran, as every other box does until the next fleet deploy. In a trial, the second play is given the build of our NVDA that the gates accepted, even where the new commit's production pin names another.
### Scheduled work takes leases too (A11-244)

Three things act on boxes on a timer, from the control plane. Each takes the same ledger, so none lands in the middle of a capture and none reboots or reconfigures a leased box. A deploy of named boxes takes it too (above).

| Task | Lease | What it does when a box is booked |
| --- | --- | --- |
| The hourly drift check (`a11y-fleet-drift.service`, `fleet-drift.ts --record`) | a shared **`read`** on every box | Reads beside a capture. `--record` runs only where the ledger's directory can be written, and otherwise asks no box and exits 2 (A11-1255). A box under a `maintain` lease is **not asked** that hour: it is recorded as unread with `under maintenance by <holder>` (`skipped` in `runs/fleet-drift.json`), and its last differences are carried, as for any box that did not answer. It never queues. |
| The daily freeze re-apply (`a11y-fleet-freeze-daily.service`, `src/fleet-leases/freeze-daily.ts`) | an exclusive **`maintain`** per box | Fires hourly from 04:11 to 23:11 UTC on the working boxes not yet frozen that day (A11-835). Queues one waiter per box as of the day's first firing, freezes the boxes it can have as a batch (`freeze.yml --limit <boxes>`), wakes the ones that are off and freezes those, and lets each go as its batch ends. It stops waiting after **45 minutes**: a box it never got is named in `leased` in `runs/fleet-freeze-day.json` (and in the hourly record's `freeze`), and the next firing tries again. From 20:00 a box still not frozen fails the unit (`systemctl --failed`) and is in `boxAlerts`. |
| A deploy of named boxes, or `fleet:own-nvda` (typed by a person or an agent) | an exclusive **`maintain`** on every box it names, for the run | Starts nothing: refused, or with `--wait` queued (A11-1094). A trial with no `--limit` leaves a leased box out (A11-983). |
| The idle power-off (`fleet-auto-off.ts --apply`) | a non-queueing exclusive **`maintain`** across each `sleep.yml` dispatch | A box under a `capture` or `maintain` lease, or named by a queued job, is kept `lease-pending`; every box is kept `batch-queued` while an all-or-nothing job waits for "any N" or `ready` boxes. If the shutdown lease cannot be taken, the box is kept. |

**Auto-off sees a job from the moment it is submitted (A11-834).** `submit`, `recapture` and `fleet facts submit` join the ledger's queue themselves, before the request is written, so the box is kept though the service has not looked yet. Directly before `shutdown.exe`, `sleep.yml` asks the queue once more (`src/fleet-leases/awaited.ts`) and leaves the box up if a job wants it, or if the ledger cannot be read; auto-off reports `keep lease-pending`. A check that cannot run also leaves the box up, and auto-off logs it as a failed dispatch. A job that arrives after `shutdown.exe` cannot stop it, and the repeated wake covers that case. A person's `fleet:sleep` asks nothing.

**Why a shared `read` lease is safe for the drift check.** It sends only `GET /health` and `GET /progress` to each worker (`probeWorker` in `fleet-status.ts`). Those are the reads that already run *during* every capture: the job runner's health check, auto-off's idle probe on every tick, and `sleep.yml`'s busy re-check. The worker's `busy` flag exists to answer them mid-capture. Waiting behind captures instead would push the "at least hourly" check (A11-205) past an hour whenever the fleet is busy. The lease records that the reading is happening, and it is refused only beside a `maintain`.

A batch whose play writes **no record** (it refused before it froze anything, as its `patch`-running guard does, or it died) is not counted as frozen or as failed: its boxes go back, and are tried again 10 minutes later until the deadline, where a box that never got a record is `unfinished` until the next firing. A play is killed after 90 minutes. A freeze that must not wait is `pnpm run fleet:freeze`, which runs `freeze.yml` at once as it always did.

The freeze is not affected by the job's queue: a job queued **before** the day's first firing keeps its turn on a box, and a job queued after it waits behind the freeze's turn on that box while a firing runs, so neither side is starved. A box that does not wake is given back at once, so no job waits behind it. If the ledger cannot be read, the freeze takes nothing and names every box `leased` at the deadline, and the drift check reads without a lease (a reading grants nothing exclusive) and says so on stderr.

`pnpm run fleet:freeze-schedule` installs the freeze unit and its timer; read them back with `systemctl cat a11y-fleet-freeze-daily.service a11y-fleet-freeze-daily.timer`. `ansible/README.md` has the day's record and what fails the unit.

### Cases and groups: a body of its own for each capture, and cases held to one box (A11-263)

A page job sends every page the same body and spreads a page's passes across boxes. Work that needs a different body per capture, or captures that must come from one box (a good/bad pair, a page's repeats, an A1/B/A2 order), is a **job of cases**:

```bash
pnpm run fleet -- capture submit --cases cases.json --boxes 2 --label A11-263
```

```json
{ "cases": [
    { "id": "form-error-silent.good", "url": "http://…/good.html", "body": { "task": "…", "probeForms": true }, "group": "form-error-silent" },
    { "id": "form-error-silent.bad",  "url": "http://…/bad.html",  "body": { "task": "…", "probeForms": true }, "group": "form-error-silent" } ],
  "groups": { "form-error-silent": { "skipWhen": { "environment": { "screenReaderVersion": "2026.1", "guidepupVersion": null } } } } }
```

- **`id`** is unique in the job, matches `^[A-Za-z0-9][A-Za-z0-9._+-]{0,160}$` and is not `manifest`. **`url`** is http(s). **`body`** is the worker's own `/capture` body for that case and is sent **exactly**, with `url` added: the page job's defaults (`DEFAULT_BODY`) are not merged in, because a client may use that body as its cache key. A body that sets `url`, `captureId` or `async` is refused, since the service sets them.
- **`group`** is optional; a case with none is a group of its own. **Every case of a group is captured on one box, in file order, one after another**, and a group is never split across boxes. Whole groups are placed largest first, each on the box with the fewest cases so far, and a box is sent one group before the next, so the lease keeps every other job off the box in between. A box left with no group is let go at once.
- `--cases` is refused beside `--pages`, `--passes`, `--steps`, `--probe`, `--body-json` and page URLs, naming the one: a job's bodies come from one place. `--boxes`, `--label` and `--freeze` are as for a page job.
- **A box that leaves mid-job** (or a restart that finds a box gone from the inventory) moves a group only whole, and only when none of its cases had ended on that box, to the boxes that are left. A group pinned to the box by a re-capture, or one that had begun there, is never moved: its pending cases fail with `<box> left the fleet; group <g> was already partly captured there, and a group is never split across boxes`. With no box left they fail with `<box> left the fleet; no box is left`.
- **Records** are `results/<case id>.a<attempt>.json` in the same shape as a page's (`{ capturedAt, worker, status, capture }`). The manifest (`"version": 2` for a case job) gains `cases` (each with `id`, `url`, `group`, `body`, `attempt`), `recaptureOf`, for each capture its `case`, `group` and `attempt`, and for each box its whole `/health` `environment` beside the fields it names today.
- **Store version.** A job of cases, or a re-capture, is written as store version 2 (`request.json` and `state.json`). The service reads versions 1 to 4. A page job is still written as version 1; a job with `--idle-before` or `--each-box` is version 4, so a service that does not know them fails it by name and never captures at once on boxes meant to be idle. A service that reads only version 1 (`fleet:jobs-install -e fleet_jobs_ref=<older>`) fails a case job naming the version, and never captures its URLs as plain pages.

### A busy box is not a failed capture

A worker answers `429` only for "a capture is already in progress". That is the box being busy, not the page failing, so (A11-651):

- **A `429` is not a capture.** No record is written under `results/` and the page goes back to `pending`. The refusal is kept on the entry as `bounces: [{ box, at, reason }]` and in the manifest. A page job gives the page to another live box; a case job keeps it on its box, because a group is never split.
- **A timeout before the deadline is not an abandoned capture.** A client rejection with a transport timeout code (`ETIMEDOUT`, `CAPTURE_LOST`) first waits for the box to report idle (`/health.busy === false`, up to the busy wait), then re-queues the page like a refusal. Only the client's own hard deadline ("did not finish within …") abandons a capture and stays a failed record.
- **A foreign window is handed on once (A11-910).** A 5xx whose `fault` is `foreign-window` (a window that is not the page's was in front) is not a capture either, the first time: the page goes back to `pending`, on another live box in a page job (with no other, the same box), on its own box in a case job. The bounce names the window and carries `fault: "foreign-window"`. A second `foreign-window` on the same capture is a failed record, so a page that opens its own window cannot go round the fleet.
- **Two in a row take the box off the job.** Two consecutive refusals, timeouts or foreign windows on a box (any other outcome resets the count) drop it with `2 captures in a row were refused or timed out; health: <the box's /health reason, "no reason given", or "no answer">`; with a foreign window among them it reads `refused, timed out or met a foreign window` and ends `; the last window: …`. A box counts one page's window once in a row: the same page showing it again neither adds to the count nor resets it. A window bounce leaves the three 5xx faults' count as it was. `fleet job status` prints it as `dropped <box>: <reason>`. Three 5xx faults in a row still drop a box, as above.
- **A failure the page caused does not count (A11-843).** The capture is a failed record, as any other, and is not retried. It neither adds to the box's three nor resets them, and neither does a 4xx. A 5xx is the page's when the worker's `fault` is `page-js-dialog` or `ended-on-error-page`, `renderer-over-limit` with a process measured over the limit (a `browserEnded` mark with `mb`; without one the box could not read the browser's memory), or `structure-sweeps-skipped` with a modal dialog holding a heading or a link (`behindModal` on the last `structureSelfCheck` mark) or with NVDA answering "none" to every sweep (at least one `sweep` mark, each with `prevStop` and `nextStop` `exhausted`, and no sweep that threw, which is a `structural` mark with an `error`; A11-1019). Every other 5xx but the seven below, one with no `fault` included, is the box's (`src/fleet-jobs/page-faults.ts`).
- **A failure that may be the page's counts only when another box captured the page (A11-1071).** The seven are `focus-walk-deadline`, `page-not-calmed`, `browse-mode-not-proven`, `page-typed-into`, `page-never-answered` (the page's renderer crashed while it loaded, or gave no reply), `page-never-drew` (the page's HTML had not arrived, which can be the page server's network) and `page-not-read` (NVDA read nothing of a page that was there). Such a failure leaves the box's three as they are, neither adding nor resetting, unless another box of the same job already has that page `done` (for a case job, that case): then it adds one. If another box captures the page later, it is added then, and the box may leave at that moment. A success on the box clears its three and the failures still waiting. So a job on one box never drops it for these seven. The waiting failures are held in the service's memory, as the count of three is, and a restart forgets both.
- **The service gives one capture 820 s (A11-1071)**, above the 780 s a worker may take to answer, and waits as long for a box still busy with one after a restart (`CAPTURE_LIMIT_MS`).

### `skipWhen`: leave a group alone when the box has not changed

A group may carry `skipWhen: { "environment": { <field>: <value>, … } }`. Before the group's first capture the service compares each named field with the `/health` `environment` it read from that box when the job started; an absent field reads as `null`. If every field matches, the group's cases are marked `skipped` (`note: "environment matches skipWhen"`): nothing is sent and no record is written. A box whose health was not read never skips. It is for a client whose cache key includes the box's environment, which only the service knows before the box is chosen: the client sends `skipWhen` for a group whose stored result already matches on everything except the environment. An empty `environment` is refused, since it would skip on every box.

### Re-capture: the same cases again, on the same boxes

```bash
pnpm run fleet -- job recapture fj-20261025T085815Z-315a1b --cases form-error-silent.bad --label A11-263
# fj-20261025T091500Z-4d5e6f     <- a NEW job ID, printed at once; wait on this one
```

- Accepted only for a **case job in state `done`**; any other state is refused, naming it. Every named case must exist in that job.
- The new job copies those cases (their URLs and bodies) and names the source in `recaptureOf`. Each case's `attempt` is one more than its last attempt in the source, so its record is `<case id>.a2.json`, and a fetch of both jobs into one directory never overwrites a record. A re-capture of a re-capture works the same way, from that job. The service sets no attempt limit: the client keeps its own.
- **Each case is pinned to the box its group was captured on in the source job**, so a re-captured bad variant is taken on the same box as the good variant it is compared with. Cases of one group named together stay a group. The new job asks for those boxes **by name**, so it queues, leases, renews, releases and drift-fails like any named job (A11-244). If a pinned box is not in the inventory, the re-capture is refused, naming the box and the group, and saying to submit the whole group as a new job. A restart does not move a pinned group to another box; its pending cases fail naming the pin.
- A skipped case can be re-captured like any other: a re-capture never carries `skipWhen`.

### Cancel

`cancel` stops the service sending the job pages. A capture already on a box ends, because the worker has no abort route, and its record is kept. Cancelling a job that has ended is refused, naming its state.

## `fleet status`: the box record, as the board reads it (A11-784)

```bash
fleet status --json     # { "readAt": "<ISO>", "sweptAt": "<ISO>", "boxAlerts": [ { "box": "a11y-worker-2", "condition": "unreachable", "since": "<ISO>" } ] }
fleet status            # one line per listed box (name, condition, hours, since), or `no box is over its threshold`, then each parked box, each asleep box, each trial, each copy of control, then `swept <ISO>`
```

The board runs `fleet status --json` every hour. `boxAlerts` holds one entry per box: `unreachable` for more than 24 h, or ready but off `deploy-pins.json` for more than 2 h, from the since-record the sweep timer (`a11y-fleet-sweep.timer`) keeps in `/var/lib/a11y-fleet-sweep/since.json`. The thresholds are applied once, in `src/fleet-since.ts`, so `fleet status` and `pnpm run fleet:status` cannot disagree about a box. The command only reads: it wakes no box and never writes the record. The compare runs on the control plane, in `/root/control`, the tree the sweep uses.

**Control's own checkouts are listed too (A11-839),** as `off-build`, because the board knows no other word for it: `control-machine:/root/control`, `control-machine:/root/fleet-jobs` and `agents-host:~/.atomaut/fleet-cli`. Each is one entry (`check: "copy"`, and `reason` says why) when it is more than 24 h behind `main`, when its updater has been failing for 24 h, or when the updater's state file is missing or 24 h old. `/root/control` is listed as soon as its last follow failed or the manifest cannot be read from it. While the manifest cannot be read, the sweep and the drift check list no box as off the build, because that cannot be told. `copies` says how every copy stands: `[{ "copy", "commit", "behindSince", "failure" }]`. The agents host's copy is there only when the installed command is the one that runs.

**A failed control-plane unit that is about no box is listed too (A11-1248),** as `off-build` with `check: "unit"`: `control-machine:a11y-gate-heartbeat.service`, whose `since` is when the failed run ended and whose `reason` gives systemd's result and the command that shows the journal. While the unit runs again the journal says how its last finished run ended. A systemd that cannot be asked is an entry that says so (`src/failed-units/` holds the list of units).

`parked` lists the boxes `ansible/park.yml` took out of the fleet until a person checks them: `[{ "box", "since", "reason", "answering" }]`. A parked box is never in `boxAlerts`. `answering: true` means it serves `/health` again and waits to be patched and unparked. A job that names a parked box fails with the reason, and `ready` or a count never takes one.

**Asleep boxes (A11-1108).** A box that the idle power-off switched off and that has not failed a wake since is `asleep`, and a job that names it wakes it. `fleet:status` says `<box> asleep (switched off by us at <time>; a job that names it wakes it)`, and `fleet status` prints the same line (`--json`: `asleep: [{ "box", "since" }]`). The sweep raises no `boxAlerts` entry for it (a freeze it missed is still listed), it holds no `fleet write` and is never parked. "Asleep" is read from three files: the power-off stamped the box (`/root/control/runs/fleet-auto-off-state.json`), the box has a wake proof no newer than that stamp (`/root/control/runs/fleet-wake-proof.json`; a failed wake deletes the proof), and the sweep's record names no failed wake of it since that stamp (`/var/lib/a11y-fleet-sweep/since.json`, `wakeFailedAt`; A11-1218). A wake tries the ledger write 3 times and says so when none worked. A box it did not wake can then read asleep until the next sweep, which is about 15 minutes after a fleet job ends and otherwise up to a day. When the files cannot be read, a silent box is `unreachable` as before and one line says `asleep boxes unread: <why>`. A deploy of named boxes wakes the ones it names (A11-1163, below). `fleet:provision`, `fleet:patch` and a deploy over the whole fleet name no box and wake none, so such a run that would reach an asleep box is refused with the `fleet:wake` command (`--allow-offline=<box>` passes it). `fleet:wake` run where there is no inventory runs itself on the control plane. A hand-run `ansible/wake.yml` that does not wake a box drops its proof too.

| exit | meaning |
|---|---|
| 0 | the record was read, with alerts or none (the board rejects any other code, so alerts never change it) |
| 1 | the record could not be read: the control plane did not answer within 25 s, the record is missing, unreadable or older than 26 h (the timer is not running), or the answer was cut. One line on stderr says why; stdout is empty |
| 2 | an unknown flag |

Real output, 2026-12-21 (installed on the agents host by `fleet-cli-agents-install.yml`, exit 0, 4.1 s): `boxAlerts` was empty. The first sweep ran at 01:10:18Z, and it saw a11y-worker-2 to 5 unreachable, so each is listed `unreachable` from 2026-12-22T01:10Z; no earlier time was recorded, and none is invented. a11y-worker-10 to 16 were first seen off the build at the same sweep and are listed `off-build` from 03:10Z the same day, if still off it. A box that has come back is absent.

## The boxes in Grafana (A11-1061)

The dashboard **The boxes** is `grafana/the-boxes.json`. A user timer on the agents host (`ansible/fleet-figures-schedule.yml`) runs `src/fleet-figures/push.ts` once a minute. It asks the control machine for `figures` and `errors`, and sends them to the store: figures to `tickets.monitoring.metrics` in the host file, error lines to the log door on the same host. The job service sends nothing, so a store that does not answer delays no job. Nothing calls a box for this and nothing wakes one.

```bash
cd ~/.atomaut/fleet-cli && node src/fleet-figures/push.ts --print   # what would be sent now; sends and writes nothing
cat ~/.local/state/a11ign/fleet-figures.json                        # the last attempt and the last send the door accepted
```

| figure | what it is |
|---|---|
| `a11y_fleet_box_state{box,state}` | 1 for the box's state, 0 for the other five |
| `a11y_fleet_jobs{state}` | page and case jobs `running` and `waiting` |
| `a11y_fleet_captures_last_hour{reader,outcome}` | captures `done` and `failed`, by reader (`guidepup` or `own`) |
| `a11y_fleet_capture_seconds_last_hour{reader,stat}` | `median` and `p90` of the captures that ended well; absent when there were none |
| `a11y_fleet_box_silent_seconds{box}` | time since the last answer, only for a box that should be on |
| `a11y_fleet_box_memory_free_bytes{box}` | memory the box had free at its last answer (A11-1095); absent for a parked box, for one the idle power-off switched off and no lease holds, and for one whose last answer was 2 minutes or more before the idle power-off's last tick. A power-off that stops ticking leaves the last numbers for up to 15 minutes, as for the silent time |
| `a11y_fleet_idle_boxes_while_jobs_wait`, `a11y_fleet_idle_while_jobs_wait_seconds` | boxes `idle` or `asleep` while a job waits, and for how long without a break (a gap of more than 5 minutes in the readings starts it again) |
| `a11y_fleet_error_lines_waiting`, `a11y_fleet_error_lines_lost_total` | error lines kept for a later send, and lines dropped because the kept ones passed 5000 lines or 1 MB |
| `a11y_fleet_service_up`, `a11y_fleet_source_read{source}` | the job service's heartbeat is under 30 s old; each record the figures were made from was read |
| `a11y_fleet_trial_box_idle_seconds{box}`, `a11y_fleet_trial_boxes_idle_while_ticket_waits`, `a11y_fleet_tickets_waiting_for_box` | how long each idle trial box has been idle (A11-1092); idle ones not kept while a ticket waits; the waits no free box satisfies. Absent when they cannot be read |
| `a11y_fleet_trial_idle_minutes_while_job_waits` | the idle minutes, added up, of the trial boxes a queued job with no box could have (A11-1159); 0 when there is none. Absent when the records cannot be read |
| `a11y_fleet_copy_behind_minutes{copy}` | whole minutes a copy of control (`control`, `fleet-jobs`, `fleet-cli`) has lacked a commit of `main`; 0 on it. Absent when it cannot be told |
| `a11y_fleet_copy_waits{copy,reason}` | 1 for the reason that holds for the copy now, 0 for the others |

A copy's reason is the first of these that holds: `updater-silent` (no check for 30 minutes), `play-running` (`/root/control` waits for a play), `jobs-running` (the job service's [first move](control-copies.md) waits for no queued or running job), `moving` (a move is under way, the service's drain included), `failed-<step>` (`plays`, `fetch`, `fast-forward`, `install`, `move`, `swap` or `play`), `next-check` (behind, and the updater has not run on it yet), `none`. A copy that was last seen on `main` has no minutes while nothing can have asked since (`updater-silent`, `failed-fetch`, `failed-plays`, a fetch under a running play failed, or git could not say). The control machine's two copies come with `figures`, and the sender reads this host's own; a state file that cannot be read gives that copy no figure, and on the control machine sets `a11y_fleet_source_read{source="copies"}` to 0.

A box is in the first state that applies: **capturing** (a capture is on it), **held** (another capture or maintain lease books it, which includes the freeze and a trial deploy), **off on purpose** (parked), **asleep** (switched off by the idle power-off with no failed wake since), **unreachable** (no answer for 10 minutes while it should be on, or the sweep saw it so, our power-off does not explain it, and it has not answered or been woken since that sweep), **idle**. A read lease books nothing. Silence is counted only across ticks of the idle power-off: a pause of more than 5 minutes starts it again, and a watch older than 15 minutes is not read. A box **should be on** when it is not parked and either a lease holds it or the idle power-off did not switch it off. So a box the power-off switched off reads `asleep`, and one switched off by hand reads unreachable and then red. A switched-off box whose wake has failed reads `idle` until the sweep sees it, and one whose wake proofs cannot be read has no state.

An error is one line, `error=<kind> box=<box> job=<id or none> reader=<guidepup|own|none>`, with the time of the error and `unit="a11y-box"`. Kinds: `capture-failed`, `capture-no-answer`, `capture-timed-out`, `capture-refused`, `foreign-window`, a capture record's own `fault`, `box-left-job`, `box-unreachable`, `update-failed`, `capture-server-restarted`, `reader-restarted`, `memory-low`, and, once a worker sends `recentErrors` on `/health`, `reader-crashed`, `reader-start-failed`, `browser-crashed`, `edge-frozen`, `browser-start-failed`, `capture-server-crashed`, `disk-low`. A `memory-low` line names the job and reader of the capture under way on the box, or of one that ended at most 60 s before (one handed back, other than a refusal, counts when that was within 60 s of the line), and ends ` process=<name> process_mb=<n>`, the program that held the most (A11-1095). The program is left out when the worker does not report one, its sample is more than 60 s old, or the name is no image name (`Memory Compression` has a space). A `browser-crashed` line names the job and reader of the crashed browser's capture, and ends ` exit=<code> during=<capture|closing|waiting>` (A11-1151): the code is Windows' exit code, such as `0xc0000005`; `exit=none` is a browser that had not ended by itself (it hung) or gave no code; `waiting` is a browser made ready ahead that no capture had yet; and both read `unknown` from a worker, or a control machine, too old to say. After them comes what Edge's own crash dump said of the fault, read on the box before the profile is removed (A11-1183): ` module=<name> module_version=<v> offset=<hex> exception=<code>`, the faulting module's base name, its file version, the fault's offset from the module's base and the exception code. `module=no-dump` is a browser that left no dump (as one that hung), `module=unreadable` a dump that could not be read, `module=none` an address in no module; the other three read `none` where not known, and all four read `unknown` from a worker too old to say. A value of another shape is left out, so it reads `unknown` too. The crash's time is the box's clock, so the control machine reads how far that is from its own out of `/health` (`environment.measuredAt`) and knows the crash to within the time the answer took and 5 s. The line names no job (`job=none`, and only the reader the box itself told) when two different jobs or readers could be the capture in that stretch, when the answer did not tell the box's clock, and for `waiting`. Only one lost while `closing` is given a capture that had ended, at most 60 s before. What Windows recorded of the crash is brought back by `fleet:logs`: `edge-crashes.json` (time, exception code, faulting module, its version and offset, of the last 14 days) and `edge-crash-reports.json` (the names, sizes and times of its report folders; no dump is copied). A box the idle power-off is switching off (under its own lease), or has switched off and that has not failed a wake since, gets no `box-unreachable` line from the sweep. An `edge-frozen` line (A11-1161) is a browser that still ran and whose DevTools port gave no answer. A browser freezes only during a capture, so the line names that capture's job and reader, told by the box's clock as for a `browser-crashed` one lost `during=capture`, and has no `exit=` or `during=` of its own. The box tells each freeze itself, so a capture that failed with the fault `edge-frozen` adds no line of its own. A line carries no page address, page text, speech or error message.

## Where the results are

`control:/var/lib/a11y-fleet-jobs/<job ID>/results/`, one record per page and pass (`<page>-<hash>.p<pass>.json`; for a job of cases, `<case id>.a<attempt>.json`, the shape `fleet_capture.mjs` writes: `{ capturedAt, worker, status, capture }`, naming the worker and never its address) and `manifest.json`: the pages, the label, the capture body, the freeze, the pinned versions from `deploy-pins.json`, each box with its worker code, Windows build, Edge and NVDA as its `/health` reported them when the job began, whether the boxes that captured agree on the fields that must match (`agreement`; recorded, it does not refuse the job), the boxes dropped and why, and every capture with its file, box, pass, status, times, and the `workerCode` and `captureProtocol` its own `capture.environment` named (`null` when it named none). `fleet job fetch` copies the directory to the agents host.

`agreement` compares the boxes a capture was sent to and ended on, `done` or `failed`, and `agreement.boxes` names them. A box that captured nothing is not compared, so a `consistent: true` does not speak for it; `boxes` still lists every box the job was given, with its versions. A box that captured and whose `/health` was not read when the job began makes `consistent` false, and is named in `mismatches` and not in `agreement.boxes`. A box whose captures name another worker code than its `/health` did when the job began also makes `consistent` false, with one line in `mismatches` (`<box>: captured with worker code <code>, but its /health said <code> when the job began`); `fleet job status` prints the line and `--json` carries it as `stampMismatches` (A11-983). The capture is kept, and `boxes[].workerCode` stays the reading at the start. While no capture has ended (the manifest written when a job starts, or that of a job that ended before any capture was sent), every box is compared.

The store is files, and each has one writer: `request.json` (`submit`, once), `state.json` and `results/` (the service), `cancel` (a marker). Each carries `"version"`: 1 for a job of pages, 2 for a job of cases or a re-capture, 3 for a facts job, 4 for a job with `--idle-before` or `--each-box`. A file of a version the service does not know fails that job and names the version.

## A restart

The service resumes every job it finds `running`. The records already written are kept. A capture the dead service had sent is taken again once its box says it is no longer busy (bounded), and its record carries `note: "re-captured after a service restart"`. A graceful stop (`SIGTERM`) lets the captures in flight end and be recorded first, so a stop re-captures nothing.

**A move to a new version is a graceful stop and a start (A11-1068)**, and happens while jobs run, except the first one from a service that cannot do what follows, which waits until no job is queued or running ([`control-copies.md`](control-copies.md)). The stopping service sends no new capture and starts no job. Until the captures under way have ended (at most the unit's 880 s) it goes on renewing every unfinished job's lease and queue place, so no other job and no freeze takes a box the job will be resumed on. It keeps beating, so a job may be submitted during the drain: the new version runs it. The new version resumes each running job on its boxes, and a job that still waited for a box keeps its place and takes it when it is free. A facts read that outlasts the 880 s is cut off and read again; it changes nothing on a box.

**A restart during an idle (A11-1002).** A service that finds the job's lease still held goes on to the same `until`, and captures at once when that time has passed. If the lease lapsed before any capture was sent (the service was down for longer than the lease's 5-minute grace, or was blocked that long), the idle **starts again** from the moment the boxes are taken back, with a line in the manifest's `notes`. If another job holds them by then, the job fails with `could not resume: ...` and nothing is captured. Once a capture has been sent, the idle is never repeated.

A job whose files cannot be read is marked `failed` with the reason; nothing is dropped silently.

## Putting it on the control plane (Ansible only)

```bash
pnpm run fleet:jobs-install                                   # the service on main
pnpm run fleet:jobs-install -- -e fleet_jobs_ref=<branch>     # a branch, to prove it before it merges
```

The service runs from `/root/fleet-jobs`, a link to the version in use, moved only by this play, so `/root/control`'s follow-`main` step cannot move a tree under a running process, and a branch can be proven without putting `/root/control` off `main`. The play builds the version in a folder of its own, asks it whether it reads every unfinished job, switches the link, restarts the service and reads it back: `SubState=running`, then a heartbeat in `service.json` that is fresh and names that commit. A version that does not come up is switched back from ([`control-copies.md`](control-copies.md)). The updater runs this play by itself every 5 minutes when `main` is ahead. After proving a branch, `pnpm run fleet:jobs-install` with the default ref puts the service back on `main`.

**Which play moves which code (A11-768).** A change to code the service runs (`src/fleet-jobs/remote.ts`, `runner.ts`, or anything they import, as opposed to `cli.ts`) reaches workers only after `pnpm run fleet:jobs-install`. `fleet-cli-agents-install.yml` moves only the agents' CLI checkout, never the service. A11-766 fixed the flush of long answers in `remote.ts` and reinstalled only the CLI, so the service kept answering cut at 8 KiB through a pipe and 16 KiB through ssh until it was deployed. Read the live commit with `fleet job status <id>`, which prints `service: …, commit …`, or `service.commit` in its `--json`.

The service sends the workers' own `/capture` and changes nothing on any box. The fleet stays frozen (A11-205).

## From the lab (A11-263)

The lab's capture clients run on the lab (CT 121, under `lab:job`), beside the corpus and the page server they lease, and they submit to this service like any other client. The lab holds no fleet key (ADR 0012). It holds its own key to the control plane, made on the lab and never copied off it, which the control plane accepts only as `restrict,command="… src/fleet-jobs/gate.ts"`. [`docs/adr/0004`](adr/0004-the-lab-submits-fleet-jobs-through-a-forced-command-key.md) gives the reasons.

```bash
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/fleet-jobs-lab-access.yml                          # the key, the gate's line, the lab's `fleet` command, and the read-back
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/fleet-jobs-lab-access.yml -e fleet_jobs_ref=<branch>  # the lab's CLI on another ref, to prove a branch before it merges
```

Run it from the agents host, which reaches both machines, after `fleet:jobs-install` has put the service on a ref that holds `gate.ts` (the play refuses otherwise). It:

1. makes `/root/.ssh/a11y-fleet-jobs` (ed25519) on the lab if it is absent, and reads only the public half;
2. puts that key in root's `authorized_keys` on the control plane as `restrict,command="/usr/bin/node --import <loader> /root/fleet-jobs/src/fleet-jobs/gate.ts" <key> a11y-lab-fleet-jobs`, replacing any earlier line with that comment (to rotate, remove the two key files on the lab and run it again);
3. checks out control at the ref (default `main`) into `/opt/a11y-fleet-cli`, installs its lockfile alone (`--frozen-lockfile --ignore-scripts`), writes `/etc/a11ign/fleet.env` (`A11Y_PVE_KEY`, `A11Y_CONTROL_HOST`) and `/usr/local/bin/fleet`;
4. reads back from the lab: `fleet lease list --json` answers the ledger's JSON, and `ssh -i /root/.ssh/a11y-fleet-jobs root@<control plane> id` is refused by the gate (exit 2).

**The gate** (`src/fleet-jobs/gate.ts`) reads `SSH_ORIGINAL_COMMAND` and accepts exactly what `controlPlaneTransport` sends: `cd /root/fleet-jobs && /usr/bin/node --import <loader> src/fleet-jobs/remote.ts` followed by single-quoted arguments. It unquotes them and runs `remote.ts` with them as an argument list (no shell, stdin and stdout passed through, the exit code returned), so `submit`, `recapture`, `status`, `cancel`, `list`, `lease-list` and `tar` work and nothing else does. Any other request (a second command, another path or loader, an unquoted argument, an empty command) is refused on stderr with the command it was given, exit 2. The lab's key therefore submits, re-captures, follows, cancels, lists and fetches capture jobs, and provisions, deploys, sleeps and reconfigures nothing.

**What a capture job needs from `lab:job`.** Every job that captures through the service (`capture`, `capture-only`, `capture-acceptance` and `-2`, `capture-real-pages`, `retrain`, `everything`, `evidence-check`, `stability`, `gate-stability`, `gate-probe-order`, `capture-check`) requires `-e label=<ticket key>` (shape `^[A-Za-z0-9._-]{1,64}$`; a launch without it is refused naming the parameter, before anything is dispatched) and gives the lab's client three environment variables:

| Variable | Value |
| --- | --- |
| `A11Y_FLEET_BOXES` | `-e workers=` (`capture-only`: names, a count or `ready`), or `-e worker=` (the stability gates and `capture-check`: one name; `evidence-check`: one name, optional), else `ready` |
| `A11Y_FLEET_LABEL` | the `label` |
| `A11Y_FLEET_WAIT` | the job's own `timeout` as `<seconds>s`, so the client's one bounded `fleet job wait` ends inside the unit's `RuntimeMaxSec` |

`lab:pipeline` takes `--label=<ticket key>` and gives it to the stages that take one; a pipeline that captures is refused without it. A qualified `gate-stability` run (`--qualify-sha`) that names no label is booked as `qualify-<row>`.

The old `A11Y_WORKERS`, `A11Y_WORKER`, `--worker=` and positional addresses stay on these jobs while the lab on the lab host is older than the clients that read the new variables; a later change removes them.

## Self-agreement (A11-668)

Does the fleet agree with itself? Every page job with two or more passes (or an `--each-box` job on two or more boxes) answers it when it ends: `manifest.json` carries `selfAgreement`, and `fleet job status <id>` prints it (`--json` carries all of it). A job with one pass, and a case job, carry `selfAgreement: null` with `selfAgreementReason`.

- **What is compared.** For each page, the first two passes whose record has status 200, a `structure` and no `error`. A page with fewer is listed under `notCompared` with why.
- **Channels.** `headings`, `landmarks`, `formFields`, `graphics`, `links`, `lists` and `focusOrder`. The units of a channel are the longer of the two lists; the agreed units are the longest order-preserving matching of the two. A channel's rate is summed across pages; the overall rate is summed across the seven.
- **U+FFFC.** Every item is read with the object replacement character (U+FFFC) removed, together with one adjacent comma separator, before anything is compared: `Search Departments, edit, \uFFFC` reads `Search Departments, edit`. An item that is only U+FFFC stays an item, empty, so the units do not change.
- **Incomplete channels.** A channel of a page is *incomplete* when the worker's `observed.<channel>.complete` is `false` in either compared pass (its sweep hit the deadline, repeated or went silent). Two passes that stopped at different points are not instability, so such a channel is compared over the rows both passes reached (the first rows, as many as the shorter list has). The rows only the longer pass has are not compared; they are reported under `incomplete`: `units`, `share` (those unreached units over unreached plus compared units), `channels` (units and pages per channel) and `pages`. A record with no `observed`, or an entry with no `complete`, counts as complete. A Tab walk at its cap is still the cause `cap-walk`.
- **`fleet job agreement --dir <dir> [--without-page <url>]... [--json]`** recomputes the report from a job fetched with `fleet job fetch <id> --to <dir>` (pass `<dir>/<id>`), with today's rules and without the service, since a job's stored `manifest.json` keeps the report as it was when the job ended. It prints what `fleet job status` prints. Read-only.
- **Causes.** Each differing unit has one cause, tried in this order: `browser-ui` (Edge's own controls, the list of announcement-emulator's `measure.py`), `cap-walk` (the walk's mark says `cap`, or it has 150 stops), `empty-walk` (one pass has none), `state-words` (equal once `visited`, `off screen` or `selected` is removed; counted per word), `numbers` (equal once digits are masked), `order-only` (the same items in another order), `other`.
- **`fleet job diff <id>`** lists the pages that differ, worst first (an incomplete channel is compared over the rows both passes reached and named beside the page). **`fleet job diff <id> --page <url>`** prints that page's differing items per channel, pass 1 beside pass 2, each row with its cause. An incomplete channel is compared over the rows both passes reached, as the report does, and the rows only one pass has are listed apart, marked unreached. Both are read-only.
- **Release gate.** A worker release proposed for the pins needs a report, see [`worker-agreement/README.md`](worker-agreement/README.md): at least 61 pages, 99.5% overall, 98% `focusOrder`, an incomplete share of at most 2%, and a correctness report that reads `CORRECTNESS: ok` (`a11ign-gate-report`, A11-711: agreement alone passes two empty captures).

## Not here yet

Leases for the runs over the whole fleet (a whole-fleet `fleet:deploy`, `fleet:provision`, `fleet:patch`, `fleet:recover`: they keep `fleet-lock.ts`'s claim and the freeze's own `patch`-running guard), the board waking an agent when a job ends, moving `capture_fleet.py` and `q3/fleet_capture.mjs` onto the service (A11-246) and lab's clients (A11-263 steps 3 and 4: the service side and the lab's route to it are above; the clients themselves follow), the recipe in the house notes (A11-247), and retention for the store. `README.md`, `CLAUDE.md` and `ansible/README.md` do not point here yet, because A11-205 holds those files.
