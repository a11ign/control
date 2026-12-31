The compute server's playbook unpacks Node into foresay's home, and `foresay-loop` goes by that one. It was in `/opt`, which a copy's container does not have, so that a pass started with `foresay-loop` ended with "No such file or directory: 'node'". A test runs the command and checks that the first folder of its PATH is in foresay's home.

Acceptance:

```bash
node --test src/compute-server.test.ts src/compute-server-loop.test.ts src/compute-server-provision.test.ts src/fleet-pins.test.ts
```
