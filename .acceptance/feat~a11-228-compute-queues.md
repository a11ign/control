The compute server has two queues with equal shares that lend to each other, and a login `foresay` that may start, see and end jobs in one namespace, held by a policy to its own user, home and image. The tests run the policy's own expressions, put into JavaScript, against 22 jobs, of which one is taken; the queues' settings are read and not run, which only a cluster can. The playbook asks the server itself for the same 22 jobs on each run, as foresay, and fails where one that asks for too much is taken.

Acceptance:

```bash
node --test src/compute-server.test.ts
```
