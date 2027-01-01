The compute server keeps the image its copies run from (A11-1266): the playbook builds it with the host's network, pins it and reads the pin back; before a pass `foresay-loop` runs, by `sudo`, one program that brings a lost image back from podman's store.

Acceptance:
```bash
node --test src/compute-server-provision.test.ts src/compute-server-image.test.ts src/compute-server-loop.test.ts
```
