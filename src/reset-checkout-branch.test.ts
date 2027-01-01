/**
 * A11-1255: `reset-checkout.yml` moves a box's local `main`, whatever `a11y_git_ref` says: `deploy.yml` keeps a box on `main` and refuses one left on old history.
 * The box step is PowerShell, which cannot run here. So Ansible renders the worker play's own shell text under its own `vars`, and each `Run "…" <arguments>`
 * line of it is run with `git` in a throwaway checkout whose `main` is behind.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { sandboxGitEnv } from "./git-safe-env.ts";

const HAVE_ANSIBLE = spawnSync("ansible-playbook", ["--version"], { encoding: "utf8" }).status === 0;
const NEEDS_ANSIBLE = { skip: HAVE_ANSIBLE ? false : "ansible-playbook is not installed on this machine, so the play's text cannot be rendered" };
const PLAY_URL = new URL("../ansible/reset-checkout.yml", import.meta.url);
/** remote set-url, fetch, cat-file, checkout --detach, branch --force, checkout branch. */
const RUN_LINES = 6;

const ENV = sandboxGitEnv({ GIT_CONFIG_GLOBAL: "/dev/null" });
const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
  { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: ENV }).trim();

type Play = { hosts: string; vars?: Record<string, unknown>; tasks: { "ansible.windows.win_shell"?: string }[] };

/** The shell text of the worker play's move, as Ansible renders it. */
function rendered(root: string, values: Record<string, string>): string {
  const plays = parse(readFileSync(PLAY_URL, "utf8"), { merge: true }) as Play[];
  const movesBranch = (task: Play["tasks"][number]) => task["ansible.windows.win_shell"]?.includes("branch --force") ?? false;
  const worker = plays.find(({ tasks }) => tasks?.some(movesBranch));
  const shell = worker?.tasks.find(movesBranch)?.["ansible.windows.win_shell"];
  assert.ok(shell, "the worker play has no task that moves the branch");
  const out = join(root, "rendered.ps1");
  writeFileSync(join(root, "render.yml"), stringify([{ hosts: "localhost", connection: "local", gather_facts: false, vars: worker?.vars ?? {},
    tasks: [{ "ansible.builtin.copy": { content: shell, dest: out, mode: "0600" } }] }]));
  const run = spawnSync("ansible-playbook", ["-i", "localhost,", join(root, "render.yml"), ...Object.entries(values).flatMap(([name, value]) => ["-e", `${name}=${value}`])],
    { cwd: root, encoding: "utf8", env: { ...ENV, ANSIBLE_LOCAL_TEMP: join(root, "local"), ANSIBLE_REMOTE_TEMP: join(root, "remote") } });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  return readFileSync(out, "utf8");
}

/** The git arguments of each `Run "…" …` line. The function's own definition has no quoted name and is not one. */
const runLines = (shell: string): string[][] => [...shell.matchAll(/^\s*Run "[^"]*" (.+)$/gm)]
  .map(([, args]) => args!.trim().split(/\s+/).map((arg) => arg.replace(/^'|'$/g, "")));

/** A box whose `main` is on an old history, and the origin that holds the new commit. */
function box(root: string) {
  const origin = join(root, "origin.git");
  const checkout = join(root, "box");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", checkout);
  git(checkout, "commit", "-q", "--allow-empty", "-m", "old history");
  git(checkout, "remote", "add", "origin", `file://${origin}`);
  git(checkout, "checkout", "-q", "--orphan", "rewritten");
  git(checkout, "commit", "-q", "--allow-empty", "-m", "new history");
  const sha = git(checkout, "rev-parse", "HEAD");
  git(checkout, "push", "-q", origin, "rewritten:main");
  git(checkout, "checkout", "-q", "main");
  git(checkout, "branch", "-q", "-D", "rewritten");
  return { checkout, sha, url: `file://${origin}` };
}

test("a run with a11y_git_ref naming another branch still leaves the box on main, at the named commit", NEEDS_ANSIBLE, () => {
  const root = mkdtempSync(join(tmpdir(), "reset-branch-"));
  try {
    const { checkout, sha, url } = box(root);
    const lines = runLines(rendered(root, { sha, new_repo_url: url, a11y_git_ref: "other" }));
    assert.equal(lines.length, RUN_LINES, JSON.stringify(lines));
    for (const args of lines) git(checkout, ...args);
    assert.equal(git(checkout, "rev-parse", "main"), sha);
    assert.equal(git(checkout, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
