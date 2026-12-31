# A11-1183, step 1 of 3: control takes a crashed browser's module and offset

A box's `browser-crashed` entry may carry what Edge's crash dump said; control checks each value's shape, puts them at the end of the log line and shows them in "Latest errors".

Acceptance:

```bash
pnpm run check --changed
```

**What the block shows:** the box watch keeps each value only in its shape; the line for a dump read, an address in no module, no dump, an unreadable dump and an older worker; the dashboard's pattern reads lines with and without the new part. No box is touched.
