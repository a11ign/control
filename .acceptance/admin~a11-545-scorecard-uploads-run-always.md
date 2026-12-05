Refs A11-545

Step 1 of 2 (a11ign/control), a follow-up to this repository's first `scorecard.yml` pull request. Its review found that `fail_on_publish_error: true` fails the Scorecard step on a refused publish, which skipped both upload steps. The results file is written before the publish, so both uploads now run `if: always()`, as scorecard-action's README says. The file is now identical again to the one in the other 11 public repositories.

Acceptance:

```bash
# GitHub's workflow schema accepts the file (the validator a11ign/.github's gate.yml uses)
npx --yes @action-validator/cli@0.6.0 .github/workflows/scorecard.yml
# the workflow as GitHub parses it (YAML, not text): triggers exactly schedule + workflow_dispatch (any form, so a flow-style `push` is caught), the cron,
# read-all at the top, no top-level env/defaults, one Ubuntu-hosted job with exactly its four permissions and no env/defaults/container/services,
# only the four approved actions, SHA-pinned and in order, no run: step, both uploads `if: always()`, publish_results and fail_on_publish_error true, no repo_token
python3 -c 'import re, yaml; w = yaml.safe_load(open(".github/workflows/scorecard.yml")); on = w.get("on", w.get(True)); triggers = {on} if isinstance(on, str) else set(on); assert triggers == {"schedule", "workflow_dispatch"}, f"triggers are {triggers}"; assert on["schedule"] == [{"cron": "27 5 * * 1"}], on["schedule"]; assert w["permissions"] == "read-all", w["permissions"]; assert not {"env", "defaults"} & set(w), "top-level env/defaults"; assert list(w["jobs"]) == ["analysis"], list(w["jobs"]); job = w["jobs"]["analysis"]; assert job["runs-on"] == "ubuntu-latest", job["runs-on"]; assert not {"env", "defaults", "container", "services"} & set(job), "job env/defaults/container/services"; assert job["permissions"] == {"security-events": "write", "id-token": "write", "contents": "read", "actions": "read"}, job["permissions"]; steps = job["steps"]; assert all(set(step) <= {"uses", "with", "if"} for step in steps), "a step other than uses/with/if (a run: step)"; assert [step.get("if") for step in steps] == [None, None, "always()", "always()"], "both uploads must run if: always()"; pins = [step["uses"].split("@") for step in steps]; assert [action for action, _ in pins] == ["actions/checkout", "ossf/scorecard-action", "actions/upload-artifact", "github/codeql-action/upload-sarif"], pins; assert all(re.fullmatch("[0-9a-f]{40}", ref) for _, ref in pins), pins; scorecard = steps[1]["with"]; assert scorecard.get("publish_results") is True and scorecard.get("fail_on_publish_error") is True, scorecard; assert "repo_token" not in scorecard, "repo_token set: the default workflow token is the Decision"; print("scorecard.yml: as required")'
```

Each line is self-contained, because the acceptance runner reads one command per line. Mutation: on scratch copies, each of these makes the structural line exit 1, and the base, where the file is absent, fails both lines:
- `if: always()` removed from either upload step, or changed to `success()`;
- `actions/checkout` or `ossf/scorecard-action` pinned by tag;
- `publish_results: false`, or `fail_on_publish_error` removed;
- a `push` trigger in block form, or in a valid flow-style mapping (which the earlier grep check missed);
- a `pull_request_target` trigger;
- a top-level `env` or `defaults`;
- `permissions: write-all`, or an extra job permission;
- a job `env`, or a `run:` step;
- another action swapped in;
- `repo_token` added;
- a daily cron;
- a self-hosted runner;
- `runs-on` misspelt (this one also fails the validator).

The unmutated file passes both lines.

What this cannot show before merge, and where it is shown: that GitHub fires the schedule, that the Scorecard API accepts the publish, and that the SARIF upload lands.
- The workflow has no `pull_request` trigger, by design.
- `workflow_dispatch` runs only once the file is on the default branch.
- scorecard-action supports publishing from "`push`, `schedule` (default branch only)".
- Workers may not start workflow runs.

The plan proves these live in Step 2. Its Acceptance checks that a `schedule` run of `scorecard.yml` succeeded, and that `api.securityscorecards.dev` answers 200 for every repository.
