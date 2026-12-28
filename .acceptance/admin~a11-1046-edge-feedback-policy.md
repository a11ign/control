A11-1046: the worker role's Edge policy sets `UserFeedbackAllowed`=0, which stops Edge's "Send feedback button removed from toolbar" notice on a new profile. The setting reaches a box by `fleet:provision`; `deploy.yml` does not include the role's policy tasks.

Acceptance:

```bash
node --test src/edge-feedback-policy.test.ts
grep -c "import_tasks: policy.yml" ansible/roles/worker/tasks/main.yml
! grep -n "policy.yml" ansible/deploy.yml
```
