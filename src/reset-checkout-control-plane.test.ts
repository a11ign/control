/**
 * `reset-checkout.yml`'s control-plane play, RUN against a throwaway checkout and local bare repositories (A11-1247), with the flags the playbook gives for running it alone. The checkout is `a11ign/control`; the run's
 * documented URL is the core's, so a URL of another repository name is refused before any write. The preflight (an https URL on GitHub, the key) is skipped by its tag.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxGitEnv } from "./git-safe-env.ts";

const HAVE_ANSIBLE = spawnSync("ansible-playbook", ["--version"], { encoding: "utf8" }).status === 0;
const NEEDS_ANSIBLE = { skip: HAVE_ANSIBLE ? false : "ansible-playbook is not installed on this machine, so the real play cannot be run" };
const ANSIBLE = fileURLToPath(new URL("../ansible/", import.meta.url));

const ENV = sandboxGitEnv({ GIT_CONFIG_GLOBAL: "/dev/null" });
const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
  { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: ENV }).trim();

/** A checkout laid out as `<root>/ansible`, and the bare repository the run names, one commit ahead of it. */
function world(root: string, { origin, named }: { origin: string; named: string }) {
  const checkout = join(root, "checkout");
  mkdirSync(join(checkout, "ansible"), { recursive: true });
  cpSync(join(ANSIBLE, "reset-checkout.yml"), join(checkout, "ansible", "reset-checkout.yml"));
  cpSync(join(ANSIBLE, "tasks"), join(checkout, "ansible", "tasks"), { recursive: true });
  writeFileSync(join(root, "inventory.yml"), "a11y_workers:\n  hosts:\n    a11y-worker-2: {}\n");
  git(root, "init", "-q", "-b", "main", checkout);
  git(checkout, "add", "-A");
  git(checkout, "commit", "-q", "-m", "here");
  git(checkout, "remote", "add", "origin", `file://${root}/${origin}`);
  const before = git(checkout, "rev-parse", "HEAD");

  const bare = join(root, named);
  git(root, "init", "-q", "--bare", "-b", "main", bare);
  git(checkout, "commit", "-q", "--allow-empty", "-m", "moved");
  const sha = git(checkout, "rev-parse", "HEAD");
  git(checkout, "push", "-q", bare, "main");
  git(checkout, "reset", "-q", "--hard", before);
  return { checkout, before, sha, url: `file://${bare}` };
}

function reset(names: { origin: string; named: string }) {
  const root = mkdtempSync(join(tmpdir(), "reset-checkout-"));
  try {
    const { checkout, before, sha, url } = world(root, names);
    const run = spawnSync("ansible-playbook", ["-i", join(root, "inventory.yml"), "-i", "localhost,", "-l", "localhost", "-c", "local",
      join(checkout, "ansible", "reset-checkout.yml"), "--skip-tags", "preflight", "-e", `sha=${sha}`, "-e", `new_repo_url=${url}`], { cwd: root, encoding: "utf8", env: ENV });
    return { status: run.status, output: `${run.stdout}${run.stderr}`, before, sha, url,
      head: git(checkout, "rev-parse", "HEAD"), origin: git(checkout, "remote", "get-url", "origin"), root };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a URL of another repository name is refused, with origin and HEAD unchanged", NEEDS_ANSIBLE, () => {
  const seen = reset({ origin: "a11ign/control.git", named: "a11ign.git" });
  assert.notEqual(seen.status, 0, seen.output);
  assert.match(seen.output, /The control plane's checkout is another repository/);
  assert.match(seen.output, /-i localhost, -l localhost -c local/, "the command the refusal gives is the one this test runs");
  assert.equal(seen.head, seen.before);
  assert.equal(seen.origin, `file://${seen.root}/a11ign/control.git`);
});

test("a new address of the same repository name moves the checkout, whether or not the old origin ends .git", NEEDS_ANSIBLE, () => {
  const seen = reset({ origin: "old-owner/control", named: "control.git" });
  assert.equal(seen.status, 0, seen.output);
  assert.equal(seen.head, seen.sha);
  assert.equal(seen.origin, seen.url);
});
