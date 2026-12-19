A11-734 (https://linear.app/a11ign/issue/A11-734/fixfleet-cli-fleet-job-agreement-job-is-missing-from-the-cli-the). The agents host's `fleet` CLI is installed by a play at control's current ref, which reads back that the installed CLI carries `fleet job agreement`. The test pins the play and runs the CLI in this checkout the way the read-back does.

Acceptance:

```bash
node --test src/fleet-cli-agents-install.test.ts
ANSIBLE_CONFIG=ansible/ansible.cfg ansible-playbook ansible/fleet-cli-agents-install.yml   # run on the agents host
fleet job agreement; test $? -eq 2                                                          # prints: fleet job agreement needs --dir ...
fleet lease list --json | head -c 40                                                        # JSON from the job service
```

**What the block shows:** the test passes; the play ends `failed=0`; the installed CLI answers `fleet job agreement` with exit 2 and `needs --dir`; the lease ledger is JSON.
