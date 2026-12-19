---
"@a11ign/control": minor
---

`fleet:status` records how long each box has been unreachable or off the build (A11-735). A new control-plane timer, `a11y-fleet-sweep.timer`, asks every 15 minutes whether a sweep is due (none yet, a day old, or a fleet job ended since). A sweep wakes the boxes that do not answer, reads the fleet again, and writes `/var/lib/a11y-fleet-sweep/since.json`: per box, `unreachableSince` and `offBuildSince` (ready but off `deploy-pins.json`, with the fields). `fleet:status` prints a line for a box over 24 h unreachable or 2 h off the build, with the action (power/network, or the converge command), and `fleet:status --json` carries the record as `since` (`sweptAt`, `boxes`, `overdue`, `unread`). A record that is missing, unreadable or over 26 h old is said so, never read as healthy. The exit code does not change. Install the timer with `ansible/fleet-sweep-schedule.yml`.
