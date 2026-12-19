`fleet:deploy` without `--trial` failed before touching any box: `ansible/tasks/converge-checkout.yml` (A11-731/A11-732, on main) gave its two guest scripts to `ansible.windows.win_shell` as a free-form string, which Ansible splits on quotes, so the apostrophes in the scripts' comments ended the task load with "failed at splitting arguments, either an unbalanced jinja2 block or quotes". The scripts are now the `cmd:` parameter. Found on the path of A11-724's whole-fleet deploy (exit 4 on main's `8cc22bde8`, reproduced locally with ansible-core 2.20).

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include src/deploy-converge-checkout.test.ts'
bash -c 'set -euo pipefail; f=$(mktemp --suffix=.yml); printf -- "- hosts: localhost\n  gather_facts: false\n  vars: {a11y_repo_path: /tmp, a11y_repo_root: /tmp}\n  tasks:\n    - ansible.builtin.include_tasks: $PWD/ansible/tasks/converge-checkout.yml\n" > "$f"; ansible-playbook -i localhost, -c local "$f" 2>&1 | grep -q "included: .*converge-checkout.yml"'
```
