---
"@a11ign/control": patch
---

`ansible/tasks/converge-checkout.yml` passes its two guest scripts as `cmd:` instead of a free-form `win_shell:` string, which Ansible split on the apostrophes in the scripts' comments ("failed at splitting arguments"), so every non-trial `fleet:deploy` failed before it reached a box (A11-724). `deploy-converge-checkout.test.ts` pins the form.
