A pass handed to the compute server gives each copy a limit of 3072 MiB (`COPY_LIMIT_MIB`), not the 2304 that Foresay's development loop takes on a smaller computer. A test hands a pass in and reads the limit the pass was given.

Acceptance:

```bash
node --test src/compute-server-gate.test.ts
```
