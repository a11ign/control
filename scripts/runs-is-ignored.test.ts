/**
 * WHAT THE PLAYBOOKS BRING BACK IS NOT COMMITTED (A11-1247): `collect-logs.yml` and `lab-log.yml` write under this checkout's `runs/`, and a fetched log of a box
 * must not ride a `git add -A` into a public repository. In `scripts/`, because only a real checkout holds this `.gitignore`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sandboxGitEnv } from "../src/git-safe-env.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const isIgnored = (path: string): boolean =>
  spawnSync("git", ["check-ignore", "-q", "--no-index", path], { cwd: ROOT, env: sandboxGitEnv({ GIT_CONFIG_GLOBAL: "/dev/null" }) }).status === 0;

test("the logs the playbooks fetch into runs/ are ignored by git", () => {
  assert.equal(isIgnored("runs/worker-logs/a11y-worker-2/nvda.log"), true);
  assert.equal(isIgnored("runs/fetched/train.log"), true);
  assert.equal(isIgnored("src/fleet-playbook.ts"), false, "positive control: the question can be answered no");
});
