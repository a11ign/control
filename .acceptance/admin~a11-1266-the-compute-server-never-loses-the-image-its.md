The compute server keeps the image its copies run from (A11-1266): the playbook builds it with the host's network from a Containerfile taken at a named commit and checked by hash, pins it and reads the pin back; `foresay-loop` begins no pass without it; no root task builds from or runs anything under `/home/foresay`.

Acceptance:
```bash
node --test src/compute-server-provision.test.ts src/compute-server-loop.test.ts
```
