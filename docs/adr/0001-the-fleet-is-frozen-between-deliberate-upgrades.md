# The fleet is frozen between deliberate whole-fleet upgrades, from one pins manifest

---
Status: accepted (the chairman, 2026-10-24, A11-205)
Amended: 2026-12-17 (the chairman, A11-670): the owner may move the worker-code pins; see the amendment below.
---

Version drift between capture boxes split the capture cache key and stopped the line again and again. Windows Update was only deferred. A 28-day patch window moved the build forward on a clock, with the newest box as its target. A 15-minute guard raced Edge's updater.

**Nothing on a fleet box upgrades by itself. Every box stays on the versions in `deploy-pins.json`, the one pins manifest, until a person edits that manifest and runs `fleet:patch -- --apply`.** The manifest holds the Windows release, build and KB, Edge, NVDA, Node and the worker code. The upgrade run moves every box to the manifest one at a time, re-freezes each box in `always:`, and ends by reading every box back.

Between upgrades, every self-updater on the box is held off by levers that take effect on standalone Windows 11 Pro. A daily run re-applies only those levers. An hourly read-only check compares every box with the manifest. Any difference fails `fleet:status`, takes that box out of capture and is announced.

This supersedes the patch window (`patch-schedule.yml`, `fleet:patch --scheduled`), the Windows Update deferrals, and "converge forward to the newest on any mismatch" as the normal response to drift. Converging is now the deliberate upgrade only.

## Considered options

- **Keep deferring and patch on a schedule.** Rejected: a deferral expires and installs on its own, and a box that misses the window falls behind. That is the drift this ends.
- **Follow the newest version automatically.** Rejected: the newest is whatever one box picked up first, so the target itself drifts.
- **A per-box exception in the manifest** (for a box whose CPU cannot run the target). Rejected: it is a second set of versions. Such a box is reported as differing until a person decides what becomes of it.

## Consequences

- The upgrade run never rolls back a box that is above the manifest. That box stops the run and is named.
- Security updates, Defender's included, arrive only when a person runs the upgrade. That person decides the cadence, not a timer.
- The manifest names the exact cumulative-update KB, so a run does not overshoot to whatever Microsoft published after the manifest was edited.
- One pin stays in the role's `defaults/main.yml`: the Intel display driver. No box reports its version live, so the provision stamp's hash of that file is the only thing that puts it in the capture cache key. It moves into the manifest when a box reports it.

## Amendment 2026-12-17 (A11-670): the owner moves the worker-code pins

The chairman decided on 2026-12-17 that the owner (Claude, delegated by the chairman) may move the fleet's worker-code pins without asking. This changes only who may start a worker-code move, and on what evidence. The decision above stands otherwise.

**What the owner may move** in `deploy-pins.json`, through a pull request as before:

- `layers.nvda-worker` (`@a11ign/screenreader-worker`) and `layers.screenreader-fleet` (`@a11ign/screenreader-fleet`), each with its version and `integrity` together.
- `core.commit`, the core half of the worker code, only when `nvda.version` stays the same. The manifest moves `nvda.version` and `core.commit` together, because NVDA arrives with guidepup at the core's lockfile. A core move that would change NVDA is a move of NVDA, and the chairman makes it.
- `lab.tag`, only in the same pull request as a `core.commit` move that needs it.

**The gate.** The owner makes the move only when all four hold:

1. The release's fleet self-agreement report (A11-668) on the dev set's 61 pages is at least 99.5% overall and at least 98% on the Tab walk (the `focusOrder` channel), run on a test box.
2. The release's CI and tests are green.
3. No exam, round or capture job is running or queued on the fleet (`fleet lease list` and `fleet job list` show none).
4. The move is the whole fleet at once (`pnpm run fleet:patch -- --apply`), and it is announced to the chairman afterwards, with the report. The announcement is a comment, with the report attached, on the Linear ticket of the pin-move pull request; the report also goes in that pull request's body.

**What stays the chairman's:** `windows` (release, build and KB), `edge` and `nvda` are moved only by the chairman. So is `node`, which is the box's runtime, not worker code.

**What does not change:** nothing on a box upgrades by itself, and there is one manifest. The upgrade is still one deliberate whole-fleet run that reads every box back.

**Consequence:** until A11-668 produces the self-agreement report, gate 1 cannot be met, so the owner can make no move under this amendment until then.

**2026-12-22 (A11-813).** The chairman approved, on 2026-12-21, moving `nvda.version` to 2026.3.2 with the worker that carries guidepup 0.41.1 (worker 0.26.0). Windows, Edge and Node do not move.

**2026-12-31 (A11-933).** The chairman approved replacing guidepup with our own reader on every box, on the condition that a comparison of all development pages shows no difference our reader causes. It is recorded in a11ign/announcement-emulator's `docs/two-readers-final-a11-933.md`. The pins move to worker 0.46.0 and to the build of our NVDA it reads with. `nvda.version`, Windows, Edge and Node do not move.
