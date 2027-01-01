---
"@a11ign/control": minor
---

The compute server removes what no comparison reads of Foresay's old passes (A11-1239). The scratch of a pass's scoring goes one hour after the pass ended. Raw readings stay for the newest three full passes, every full pass of the last 48 hours, every other pass of the last 24, and each pass that one under way names with `--before`; with less than 60 GB free the run before a pass takes both ages down to one hour, oldest first. Tables, misses and logs stay. An unfinished reading older than 24 hours goes. A pass under way, or with a `keep` file, is left whole.

- `ansible/compute-tidy.yml` lists what would go, by kind, and changes nothing; with `-e foresay_tidy=remove` it removes, and from then on each pass removes before it begins and a daily timer too.
- No pass begins with less than 30 GB free, and `status` says so. A `--before` naming a removed pass is refused: "its readings were removed on <date>".
- New asks `keep <name> <why>` and `release <name>`.
