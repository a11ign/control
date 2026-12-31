A key that the compute server's inventory names may hand in a pass of Foresay, ask after it, read its log and fetch what it found. sshd runs `foresay-gate` for such a key whatever it asks for, with no terminal and no forwarding, and with no key named none gets in.

A pass is of a commit that is in a branch of Foresay's own repository, given in full, and is run in a checkout of its own. It reads all the pages, or some of them beside an earlier pass. Anything else is refused, and nothing is started.

The tests run the gate as sshd does, against stand-ins for `systemd-run` and `foresay-loop`, and write the keys with the playbook's own step.

Acceptance:

```bash
node --test src/compute-server-gate.test.ts src/compute-server-loop.test.ts
```
