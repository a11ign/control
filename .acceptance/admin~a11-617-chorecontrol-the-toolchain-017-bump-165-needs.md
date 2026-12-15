A11-617 (https://linear.app/a11ign/issue/A11-617/chorecontrol-the-toolchain-017-bump-165-needs-the-dependabot-config): replaces Dependabot's a11ign/control#165 (`@a11ign/toolchain` 0.15.0 to 0.17.0) with the bump to `^0.17.3` and the change toolchain 0.16.0 requires of each consumer.

What the change does: `dependabot-auto.yml` is regenerated onto `workflow_run` of `ci`, both Octo STS policies (`dependabot-approve`, `dependabot-guard`) are bound to `main`'s ref and `workflow_run`, and the trigger guard in `scripts/auto-arm-octo-sts.test.ts` no longer exempts the generated file. `.github/dependabot.yml` is unchanged by the regeneration.

Acceptance:

```bash
pnpm install --frozen-lockfile
# the committed files are what --write produces, and both policies are what --check requires of them
pnpm exec dependabot-config --check
# the toolchain the lockfile resolves
grep -qxF '        specifier: ^0.17.3' pnpm-lock.yaml
# both policies: the event, main's ref with control's ids, and the approve policy's actor pin
grep -qxF '  event_name: workflow_run' .github/chainguard/dependabot-approve.sts.yaml
grep -qxF '  event_name: workflow_run' .github/chainguard/dependabot-guard.sts.yaml
grep -qxF 'subject: repo:a11ign@320310787/control@1388789712:ref:refs/heads/main' .github/chainguard/dependabot-approve.sts.yaml
grep -qxF 'subject_pattern: repo:a11ign@320310787/control@1388789712:ref:refs/heads/main' .github/chainguard/dependabot-guard.sts.yaml
grep -qxF '  actor_id: "49699333"' .github/chainguard/dependabot-approve.sts.yaml
# the drift test and the trigger guard, with no exemption
pnpm exec rstest run --config scripts/rstest/rstest.config.ts scripts/dependabot-config.test.ts scripts/auto-arm-octo-sts.test.ts
pnpm run typecheck
pnpm run layout-check
```

**What the block shows:** the regenerated workflow and both policies pass `dependabot-config --check`; no workflow in the repository, `dependabot-auto.yml` included, declares `pull_request_target`; a generated-header `dependabot-auto.yml` that declares it is refused.

**What it does not show:** that the Octo STS server accepts a Dependabot-triggered `workflow_run` mint for this repository (measured under a11ign/agent-org's policy of this shape, run 47400743809, not here), or the repository's `checks` job, which lints in a11ign/a11ign's core checkout. Both are read from the pull request's checks and the first Dependabot pull request after merge.
