The compute server has two queues with equal shares that lend to each other, and a login `foresay` that may start, see and end jobs in one namespace, held by a policy to its own user, home and image. The tests read the settings; they do not run the policy or the queues, which only a cluster can. The playbook does on each run: it asks for a job that would be root with the whole disk, as foresay, and fails where the server would take it.

Acceptance:

```bash
node --test src/compute-server.test.ts
```
