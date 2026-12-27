A11-1060: a worker deploy, a trial included, fails when the worker release it put on a box would refuse the build of our NVDA there, naming both builds; a box without our NVDA, and a release with no checker, get a warning. `own-nvda.yml` refuses to install such a build before anything is changed, unless `-e own_nvda_pin` names it.

`ansible-playbook` and `pwsh` must be on `PATH`, or the play tests skip, and a skip is not a pass. The run takes about 2 minutes.

Acceptance:

```bash
node --test src/deploy-own-nvda.test.ts
node --test --test-name-pattern="worker on a box|named by the override|no checker|cannot answer" src/own-nvda-play.test.ts
grep -n "A trial that captures with our NVDA needs an add-on build the release takes" docs/fleet-jobs.md
```
