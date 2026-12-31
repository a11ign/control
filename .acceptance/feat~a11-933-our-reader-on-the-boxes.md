# Every box gets the pinned build of our NVDA (A11-933)

A deploy without `--trial` and the worker role install the build `ansible/files/own-nvda.json` names, such a deploy fails on a box without it, `fleet:own-nvda --put-back` and `--off` put that build back, and `--fetch-pinned` puts it on the control machine.

One exception, wanted: where `fleet:own-nvda` itself runs the deploy (`own_nvda_follows`), the deploy installs nothing and only warns about a missing build, because the play that comes next puts one on. A trial's deploy only warns too.

Not run here: the deploy of a real box. The steps are run by the real `ansible-playbook` against fake boxes.

Acceptance:

```bash
node --test src/own-nvda-play/every-box.test.ts src/deploy-own-nvda.test.ts src/fleet-own-nvda.test.ts src/fleet-deploy-runs/box-run.test.ts
```
