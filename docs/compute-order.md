# The order of Foresay's passes on the compute server (A11-1295)

The compute server reads up to 24 copies at a time (Foresay is sure of half of that, and has the rest while test runs do not ask for it). A pass makes its copies one by one as it goes, and the queue (Kueue) takes the waiting ones by **priority, then by age**. The priority is set where a copy is made, by what its pass is for.

## The order

The first row that fits decides.

| Order | When | Class on the copy (priority) |
|---|---|---|
| `first` | handed in with `--first "<why>"` | `foresay-first` (100) |
| `last` | a repeat: another pass has the same commit and the same pages, did not fail, and still has its readings | `foresay-last` (-100) |
| `first` | a full pass (`--full`), also one started by hand on the server, and a production exam | `foresay-first` (100) |
| `usual` | everything else | none (0) |

- **Nothing that runs is stopped.** No queue preempts. A `first` pass takes the places that come free.
- A pass started by hand on the server is never `last`. Neither it nor a pass from before the install counts as the "another pass" that a later one repeats.
- It holds for the copies a pass makes later too, those of its second build among them.
- `--first` takes a reason of one line, 200 characters at most, and comes last: `foresay-server submit <name> <commit> --only <pages> --before <pass> --first "<why>"`.
- **A base needs `--first` too.** A pass waits for its `--before`, so `--first` on the second alone does not bring the first of the two forward.
- "The same pages" is the same `--only` list in any order (`worst:<n>` only with the same `--before`, which is what chooses the pages), or `--full` with the same `--also` set. A pass still under way counts, so of four readings handed in together one is usual and three are last. `--first` lifts this.

## What `foresay-server status` says

For each pass that is under way and has an order:

| Field | What it says |
|---|---|
| `order`, `orderBecause` | the order and why, such as the pass it repeats |
| `copiesRunning`, `copiesWaiting` | its unfinished copies. One that the queue holds back waits |
| `shouldEnd` | when it should end, in UTC |
| `endNotKnown` | instead of `shouldEnd`, why: it waits for the pass named as its `--before`, it waits for its turn, it is building (its pages are not listed yet, about 3 minutes), no page of it has a time, or its unit is gone without an end |
| `startedByHand` | the out folder of a pass started on the server without the gate, listed as `hand.<pid>` |

A pass that was already under way when this was installed has no order record, and is shown without these fields. Where the cluster gives no answer within 10 seconds, the counts are left out; where a pass's list of pages cannot be read, its end is, and so are the ends of the passes of its order or a lower one. A line on the error output says so.

## What the forecast leaves out

`shouldEnd` is worked out from each page's last known seconds: all work of a better order is ahead, and of each pass of the same order no more than the pass's own work, divided by 24 copies, never less than its longest page, plus the time a pass takes beside its reading.

- It is a forecast for what is handed in now. A pass handed in later with a better order puts it back.
- A pass adds no work ahead until it has listed its pages: not while it builds, nor while it waits for its `--before` or for its turn.
- A `first` pass does not get the whole server at once: it has at most 24 copies, and when one ends, a waiting usual copy may take the place before the next one is made.
- Test runs share the server by a quota of their own and are not counted. It divides by 24 all the same, so it is early while they hold their half.
- **For a pass that waits, it is early.** The longest-page floor is counted from now, as if that page started at once, so the time moves later while the pass waits (below).

## Shown on the server (2 January 2027, UTC)

The play was run at control `b5ed858` (`failed=0`, the two classes read back as 100 and -100, the old reordering loop removed). Two passes of Foresay's `main` `ee950765` were then handed in, both `--only` three pages (other pages in each) `--before a11-1208-base`, while two other passes were under way. `foresay-server status` was saved every 10 to 25 seconds.

| Time | What happened |
|---|---|
| 14:31:15 | `a11-1295-usual` handed in |
| 14:32:28 | `usual` has 8 copies waiting, none running |
| 14:32:33 | `a11-1295-first` handed in with `--first` |
| 14:33:40 | **`first` has a copy running**; `usual` has 8 waiting, none running |
| 14:38:24 | a copy that `first` made later runs at once; `usual`'s 8 still wait |
| 14:40:13 | `usual` has its first running copy; `first` has none waiting |
| 14:41:41 to 14:41:55 | `first` ends, `done` |

- `shouldEnd` of `first`, when it listed its pages (14:33:40), was 14:39:01: **it ended about 2 min 45 s later than that.** From 14:38:10 to 14:40:13 the forecast said 14:41:42, within 15 seconds of the end. Then it moved later again, and said 14:43:07 just before the pass ended.
- `shouldEnd` of `usual` was 14:51:44 when it listed its pages. At 14:51:36 it still had 8 copies unfinished and said 14:59:54.
- The two passes handed in before the install were listed without the new fields, as above.
- `status` counts copies by pass and does not show their class. That every later copy of a `first` pass carries it is held by `src/compute-server-turns.test.ts`.
