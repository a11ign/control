---
"@a11ign/control": patch
---

The drift check compares each box's display with the fleet's pin. `Display` joins the fields `fleet:status` and `fleet:drift` read (the expected `<width>x<height>` comes from `worker_display_mode` in the worker role's defaults, the box's value from `/health` `displayMode`), so a box on another display, such as the 1024x768 one that captured the narrow layout of two pages in A11-760's gate re-run, is named, out of new jobs and dropped from running ones, with `fleet:provision` as its remedy.
