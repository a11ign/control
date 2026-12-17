# Fleet reading: the fleet reads pages at 1920x1080, maximised, at 100% scaling (A11-643)

Read 2026-12-17 (the rollout from 01:34Z, the reading job at 05:02Z) by the A11-643 worker, an unattended agent on the
agents host. The commands are `fleet:wake`, `fleet:status -- --json`, `fleet:deploy`, `fleet:provision`, each box's
`GET /health`, and one fleet capture job. Boxes are named by inventory name; no address is written here.

The decision behind it is the chairman's of 2026-12-16 (A11-643): the fleet reads pages at the most common desktop size,
and #1567's display mode was read off the old calibration corpus and never chosen. The worker release that carries the
window is `@a11ign/screenreader-worker` 0.15.0 (A11-643 step 1), and control pins it with the display mode and the scaling
(step 2, control#169).

Three facts are kept apart, as `browsers.ts` keeps them:

| term | what it is | where it is read |
|---|---|---|
| `displayMode` | what the screen holds | `/health` `environment.displayMode` |
| `windowSize` | what the worker asks Edge for | `/health` `environment.windowSize`, a cache key |
| viewport | what the page was laid out at: `innerWidth` x `innerHeight`, and `devicePixelRatio` | each capture's `environment` |

## The answer today: 10 of 15 boxes hold 1920x1080 and one viewport; 5 boxes did not answer

| the claim | before the rollout | after it |
|---|---|---|
| boxes that answer `/health` | 10 of 15 | **10 of 15** |
| one display mode among those that answer | **1** (1024x768 on all 10) | **1** (1920x1080 on all 10) |
| one `windowSize` | **1** (1024x768) | **1** (1920x1080) |
| one `provisionRevision` | **1** (`a20963f766666de8`) | **1** (`315c65dadba52eda`) |
| one `workerCode` / `captureProtocol` | 1 (`47dcd71db00697b3`, protocol 24) | **1** (`f5c4730476e28f22`, protocol 25) |
| one Edge, one Windows build, one NVDA | 1 (156.0.4314.42, 26300.9711, 2026.1.1) | **1, unchanged** |
| one viewport | 1008 x 729 (the ticket's figure; not re-measured, the fleet was 1024x768) | **1: 1920 x 1009, `devicePixelRatio` 1** |

**The fleet's viewport is 1920 x 1009 at a `devicePixelRatio` of 1, on every box that answered.** `innerWidth` 1920 is
only reachable in a maximised window (a restored one reads about 1904), so the window is maximised. `innerHeight` 1009 is
the 1080 px screen less the taskbar and the app window's title bar. It was recorded, not chosen, and the ten boxes agree.

**Done-when is not met for the whole fleet.** Five of the fifteen inventory boxes (2, 3, 4, 5 and 11) were off the
network before the rollout, did not answer two rounds of Wake-on-LAN, and so were not moved and cannot report. They are
listed below.

## The reading: one row per inventory box

Each row is the `environment` of that box's captures in fleet job `fj-20261217T050221Z-0aa20a`: the same three pages as
the first box's smoke capture (`https://example.com/`, `https://en.wikipedia.org/wiki/Main_Page` and
`https://www.sfgate.com/`), three pages x ten passes, so every ready box captured every page once. All 30 captures are
`done` (HTTP 200), and each box's three captures carry one identical `environment`.

| box | displayMode | displayAdapter | windowSize | innerWidth x innerHeight | devicePixelRatio | browserVersion | windowsBuild | provisionRevision | workerCode | captureProtocol |
|---|---|---|---|---|---|---|---|---|---|---|
| a11y-worker-2 | not read: off the network | not read | not read | not read | not read | not read | not read | not read | not read | not read |
| a11y-worker-3 | not read: off the network | not read | not read | not read | not read | not read | not read | not read | not read | not read |
| a11y-worker-4 | not read: off the network | not read | not read | not read | not read | not read | not read | not read | not read | not read |
| a11y-worker-5 | not read: off the network | not read | not read | not read | not read | not read | not read | not read | not read | not read |
| a11y-worker-6 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |
| a11y-worker-7 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |
| a11y-worker-8 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |
| a11y-worker-9 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |
| a11y-worker-10 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |
| a11y-worker-11 | not read: off the network | not read | not read | not read | not read | not read | not read | not read | not read | not read |
| a11y-worker-12 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |
| a11y-worker-13 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |
| a11y-worker-14 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |
| a11y-worker-15 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |
| a11y-worker-16 | 1920x1080 | Intel(R) UHD Graphics 630 | 1920x1080 | 1920 x 1009 | 1 | 156.0.4314.42 | 26300.9711 | 315c65dadba52eda | f5c4730476e28f22 | 25 |

**Verdict.** One viewport on the ten boxes that answered: 1920 x 1009 at a `devicePixelRatio` of 1 (workers 6, 7, 8, 9, 10,
12, 13, 14, 15 and 16). No box reports a different one. Workers 2, 3, 4, 5 and 11 report none.

Before, the same ten boxes read (each box's `/health`, 2026-12-17 01:30Z, before any move): `displayMode` 1024x768,
`windowSize` 1024x768, protocol 24, `workerCode` `47dcd71db00697b3`, `provisionRevision` `a20963f766666de8`, the same
Intel UHD Graphics 630, the same Edge, Windows build and NVDA as after.

`fleet:status` after the rollout reads `fleet UNKNOWN`: the 10 that answered agree and are on the manifest, and 5 of 15 could
not be compared. It reads that way until the five answer.

## Boxes that did not hold the mode

No box that answered failed to hold 1920x1080. On all ten, `set-display-mode.ps1` printed `set to 1920 x 1080` (the
mode read 1024 x 768 before it), the scaling task printed `the screen reads 96 DPI, pinned 96 (100 percent)`, and the
box's `/health` reads the mode back. The one box that needed a second step (worker 7) is in the notes.

The boxes that could not be moved are the five that did not answer, and **their display adapter and what
`set-display-mode.ps1` prints on them are unread**: nothing was ever sent to them.

| box | what was tried | what it read |
|---|---|---|
| a11y-worker-2 | `fleet:wake` (twice: before the rollout and after it), `fleet:status` | no layer-2 answer; `EHOSTUNREACH` on `/health` |
| a11y-worker-3 | the same | the same |
| a11y-worker-4 | the same | the same |
| a11y-worker-5 | the same | the same |
| a11y-worker-11 | the same | the same |

Their remedy is a walk to the machine (cable, power, or the firmware's Wake-on-LAN), which `fleet:status` says only the
chairman can make. They are left as they are. They were passed to the deploy and the provision by name with
`--allow-offline`, and not rolled back or removed from the inventory. When one answers, `fleet:deploy
--allow-protocol-change` then `fleet:provision`, each with `--limit=<box>`, bring it to this reading.

## Notes on the rollout

1. **The first box was read before the others moved.** a11y-worker-6 was deployed and provisioned alone, then captured
   three pages (`example.com`, the English Wikipedia main page and `https://www.sfgate.com/`; job
   `fj-20261217T014756Z-130cab`). All three read `innerWidth` 1920, `innerHeight` 1009 and `devicePixelRatio` 1. The sfgate
   capture is recorded and not judged here; that is A11-644's work.
2. **Control has no deploy smoke capture page**, so those three pages were the worker's own choice.
3. **The deploy took `--ref=main`.** A guest checks `ref` out in the core repository, which has no control branch, so a
   branch name of control's fails with `pathspec ... did not match`. Local `main` in the checkout was 334 commits behind and
   was fast-forwarded to `origin/main` (`9614fe2b5`, the merge of control#169) first.
4. **Worker 7 took two goes.** Its deploy laid the new code, then hung at the reboot and the local command timed out at 28
   minutes; the box came back serving `f5c4730476e28f22` while still at 1024x768. The provision started then was refused
   for the fleet lock the deploy still held. It was provisioned again once the other boxes had finished, and read back
   1920x1080 at `provisionRevision` `315c65dadba52eda`.
5. **One box at a time, 11 to 14 minutes a box** (a deploy that reboots, then a provision), 01:34Z to 04:22Z.
6. **The reading job needed every ready box free, and the same pages file.** A first job of three pages x one pass would
   have reached only three boxes, so it was cancelled; a cancel does not stop a capture already sent, and it held three
   boxes. Two one-page jobs of ten passes failed at once for it (`10 passes need 10 different boxes and only 7 are
   given`). A third, `fj-20261217T044735Z-20c734` (`example.com` only, ten boxes), read the same environment on all ten,
   and was then redone as the job above with the full pages file, after review of this document asked for the same pages
   file as the first box and for the `workerCode` and `captureProtocol` columns.
7. **Nothing else moved.** Edge (156.0.4314.42), the Windows build (26300.9711) and NVDA (2026.1.1) read the same before and
   after on all ten. The worker code moved from `47dcd71db00697b3` to `f5c4730476e28f22` and `captureProtocol` from 24 to
   25, as the pin move in control#169 said it would.
