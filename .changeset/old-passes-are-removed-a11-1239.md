---
"@a11ign/control": minor
---

The compute server removes what no comparison reads of Foresay's old passes (A11-1239). Kept whole: a pass under way or waiting, each pass that one names with `--before`, the newest three full passes, every pass of the last 48 hours, and a pass with a `keep` file. Of every other pass the raw readings and the scoring's scratch go; tables, misses and logs stay. An unfinished reading older than 24 hours goes.

- `ansible/compute-tidy.yml` lists what would go and changes nothing; with `-e foresay_tidy=remove` it removes, and from then on the gate removes before each pass and a daily timer too.
- The gate begins no pass with less than 30 GB free and says so in `status`. A `--before` naming a removed pass is refused: "its readings were removed on <date>".
- New asks `keep <name> <why>` and `release <name>`.
