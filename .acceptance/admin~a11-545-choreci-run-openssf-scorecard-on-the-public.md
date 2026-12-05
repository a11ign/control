Refs A11-545

Step 1 of 2 (a11ign/control): `.github/workflows/scorecard.yml` runs OpenSSF Scorecard weekly (Monday 05:27 UTC) and on `workflow_dispatch`, publishes the score to the public OpenSSF API (`publish_results: true`, the chairman's decision of 2026-12-05 on A11-545) and uploads the SARIF to code scanning. It uses the default workflow token, so Branch-Protection reads as partial. Every action is pinned to a commit SHA; there is no `push` trigger, no `pull_request_target`, no top-level `env`/`defaults` and no `run:` step, which are Scorecard's rules for a result its API accepts. The same file lands in all 12 public a11ign repositories. Step 2 reads the first published scores and triages them.

Acceptance:

```bash
set -euo pipefail
f=.github/workflows/scorecard.yml
fail() { echo "FAIL: $*" >&2; exit 1; }
# GitHub's workflow schema accepts the file (the validator a11ign/.github's gate.yml uses)
npx --yes @action-validator/cli@0.6.0 "$f"
# comments say why; the checks below read only the YAML
body=$(grep -vE '^[[:space:]]*#' "$f")
# every action is pinned to a 40-character commit SHA
uses=$(printf '%s\n' "$body" | grep -E '^[[:space:]]*(- )?uses:' || true)
[ "$(printf '%s\n' "$uses" | grep -c 'uses:')" -eq 4 ] || fail "expected 4 uses: lines"
if printf '%s\n' "$uses" | grep -vqE 'uses: [^@ ]+@[0-9a-f]{40}( #.*)?$'; then fail "an action is not pinned to a commit SHA"; fi
# the score is published, and a refused publish turns the run red
printf '%s\n' "$body" | grep -qE '^[[:space:]]+publish_results: true$' || fail "publish_results: true missing"
printf '%s\n' "$body" | grep -qE '^[[:space:]]+fail_on_publish_error: true$' || fail "fail_on_publish_error: true missing"
# no push trigger, no pull_request_target, no top-level env/defaults, no run step, no write scope at the top
if printf '%s\n' "$body" | grep -qE '^[[:space:]]+push:|pull_request_target|^env:|^defaults:|^[[:space:]]+(- )?run:'; then fail "forbidden key present"; fi
printf '%s\n' "$body" | grep -qE '^permissions: read-all$' || fail "top-level permissions is not read-all"
# the job's steps use only the four approved actions
actual=$(printf '%s\n' "$uses" | sed -E 's/.*uses: ([^@]+)@.*/\1/' | sort)
expected=$(printf '%s\n' actions/checkout actions/upload-artifact github/codeql-action/upload-sarif ossf/scorecard-action)
[ "$actual" = "$expected" ] || fail "steps use other actions: $actual"
echo "scorecard.yml: all checks pass"
```

Mutation: on scratch copies, each of these makes the block exit 1: `actions/checkout` pinned by tag, `ossf/scorecard-action` pinned by tag, `publish_results: false`, `fail_on_publish_error` removed, a `push` trigger added, a `pull_request_target` trigger added, a top-level `env`, a top-level `defaults`, `permissions: write-all`, a `run:` step, `actions/upload-artifact` swapped for another action, and `runs-on` misspelt (the validator). The unmutated file exits 0. On the base the file is absent and the block exits 1.
