---
"@a11ign/control": patch
---

The self-agreement report no longer counts a sweep cut by its deadline as disagreement (A11-694). A channel with `observed.<channel>.complete === false` in either pass is left out of the figure and reported under `incomplete` (units, share, channels, pages); the worker release gate refuses an incomplete share over 2% and a report that has none. U+FFFC and its comma separator are removed from every item before comparing. `fleet job agreement --dir <fetched job>` recomputes a finished job's report locally.
