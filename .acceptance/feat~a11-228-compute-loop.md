The playbook gives the compute server what a pass of Foresay needs: the packages, Node from a download checked against a sha256, the repository, the copies' image where it is absent, and `foresay-loop`. That command runs the development loop with containers for its copies and the saved pages served from the server's own address; it refuses any user but `foresay`. The tests run the command against a stand-in for the loop, and the playbook's own steps for the login, the code and the image against stand-ins for `loginctl`, `podman` and `k3s`. The saved pages are third parties' and are copied by hand: the playbook does not bring them. The server's Node version is its own and not the boxes', so the test that a fleet version is written once lets that one line through and no other.

Acceptance:

```bash
node --test src/compute-server.test.ts src/compute-server-loop.test.ts src/compute-server-provision.test.ts src/fleet-pins.test.ts
```
