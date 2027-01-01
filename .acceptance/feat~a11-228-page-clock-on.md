Every pass handed to the compute server holds its pages' own clock (`AE_PAGE_CLOCK=1`, A11-1201 of announcement-emulator), so that what a page says does not hang on how many pages are read at once. A test hands a pass in and reads what it was given.

Acceptance:

```bash
node --test src/compute-server-gate.test.ts
```
