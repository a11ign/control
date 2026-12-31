The compute server has two queues with equal shares that lend to each other, and a login `foresay` that may start, see and end jobs in one namespace, held by a policy to its own user, home and image. The playbook asks the server for 22 jobs on each run, as foresay, and fails where one that asks for too much is taken or the plain copy is refused; the tests run that task against a stand-in for the server. They also run the policy's own expressions against the same 22 jobs, put into JavaScript: Kubernetes's own evaluator is not run by any test, and neither are the queues, which only a cluster can. The playbook's 22 jobs are what holds the policy to that evaluator, on the server.

Acceptance:

```bash
node --test src/compute-server.test.ts src/compute-server-attempts.test.ts
```
