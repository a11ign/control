`a11ign/toolchain` was transferred to `hey-proxie/toolchain` on 2026-12-18 (repository id 1405342348, unchanged). GitHub does not follow a repository redirect for a reusable workflow's `uses:`, so every call to `a11ign/toolchain/.github/workflows/...` stopped loading: a pull request's CI ran ZERO jobs and the required gate never reported (e.g. hey-proxie/atomaut#2469 at 18:40Z). This repoints those calls in .github/workflows/ci.yml .github/workflows/release.yml to `hey-proxie/toolchain` at the same pinned SHAs (the history moved with the repository); tests that assert the path follow it.

The behaviour under test is GitHub resolving the call, and this pull request's own CI is that test: its runs load and execute the called jobs (`changeset` / `changeset-required`, the release dry-run where present), which ran zero jobs on any pull request opened after the transfer and before this change. Revert the `uses:` line and the run fails to load again ("workflow file issue").

Acceptance:

```bash
bash -c 'set -euo pipefail; ! grep -rnE "uses: *a11ign/toolchain/" .github/workflows'
bash -c 'set -euo pipefail; grep -rqE "uses: hey-proxie/toolchain/\.github/workflows/[a-z-]+\.yml@[0-9a-f]{40}$" .github/workflows'
```
