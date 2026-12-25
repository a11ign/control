/** A11-732: `deploy.yml` moves a guest's core checkout through one converge step, and `reset-checkout.yml` stays the purge-only play. Read from the files, no guest. */
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { sandboxGitEnv } from "./git-safe-env.ts";

const read = (relative: string): string => readFileSync(fileURLToPath(new URL(`../ansible/${relative}`, import.meta.url)), "utf8");
const code = (text: string): string => text.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");

test("deploy.yml includes tasks/converge-checkout.yml and has no inline merge --ff-only", () => {
  const deploy = code(read("deploy.yml"));
  assert.match(deploy, /tasks\/converge-checkout\.yml/);
  assert.doesNotMatch(deploy, /merge --ff-only/);
});

test("the converge task has one move: detach, force main, check main out, read HEAD back", () => {
  const task = code(read("tasks/converge-checkout.yml"));
  const detach = task.indexOf("checkout --quiet --detach");
  const force = task.indexOf("branch --force");
  const back = task.indexOf('Run "checkout" checkout --quiet main');
  assert.ok(detach > 0 && force > detach && back > force, "checkout --detach, then branch --force main, then checkout main");
  assert.match(task, /branch --force main \{\{/);
  assert.doesNotMatch(task, /merge --ff-only/);
  assert.match(task, /rev-parse HEAD/, "HEAD is read back");
});

test("deploy.yml still asserts the guest is on the commit it was told to be on, after the move", () => {
  assert.match(read("deploy.yml"), /The guest is ON the commit it was told to be on/);
});

test("reset-checkout.yml is the only play that sets origin's URL, and the converge task never does", () => {
  assert.match(read("reset-checkout.yml"), /remote set-url|set-url/);
  assert.doesNotMatch(read("tasks/converge-checkout.yml"), /set-url/);
  assert.doesNotMatch(read("deploy.yml"), /set-url/);
});

// A11-724: Ansible splits a free-form `win_shell: |` block as one argument string, so the apostrophes in the script's comments ("deploy.yml's",
// "guest's") ended the load with "failed at splitting arguments" and every non-trial deploy failed before it touched a box. The script goes in `cmd:`.
test("every win_shell task of the converge file passes its script as cmd:, never as a free-form string", () => {
  const lines = read("tasks/converge-checkout.yml").split("\n");
  const shells = lines.flatMap((line, index) => (/^\s*ansible\.windows\.win_shell:/.test(line) ? [index] : []));
  assert.ok(shells.length >= 2, "the converge file runs two guest scripts");
  for (const index of shells) {
    assert.match(lines[index]!, /win_shell:\s*$/, `line ${index + 1}: nothing follows win_shell: on its line (a free-form string is split on quotes)`);
    assert.match(lines[index + 1]!, /^\s+cmd:\s*\|/, `line ${index + 2}: the script is the cmd: parameter`);
  }
});

// ---------------------------------------------------------------------------------------------------------
// A11-948: the REAL tasks of `converge-checkout.yml`, run against a throwaway core and box. The guest scripts are untouched; only their module is swapped
// (`win_shell` -> `shell` under `pwsh`). The two control-plane tasks keep their shape, with no manifest or network: the pin and the branch tips come from the
// throwaway core, and the decision is the real `decideFromJson`.

const HAVE_TOOLS = ["ansible-playbook", "pwsh"].every((tool) => spawnSync(tool, ["--version"], { encoding: "utf8" }).status === 0);
const NEEDS_TOOLS = { skip: HAVE_TOOLS ? false : "ansible-playbook or pwsh is not installed on this machine, so the real converge tasks cannot be run" };
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

type Task = Record<string, unknown> & { name: string };

function convergeTasks(): Task[] {
  const script = "import sys,json,yaml\nprint(json.dumps(yaml.safe_load(open(sys.argv[1]))))";
  const file = fileURLToPath(new URL("../ansible/tasks/converge-checkout.yml", import.meta.url));
  return JSON.parse(execFileSync("python3", ["-I", "-c", script, file], { encoding: "utf8" })) as Task[];
}

/** The task as this machine can run it. */
function runnableHere(task: Task, named: { pin: string; lsRemote: string }): Task {
  const { "ansible.windows.win_shell": guestScript, "ansible.builtin.command": planeCommand, ...rest } = task;
  if (guestScript) return { ...rest, "ansible.builtin.shell": guestScript, args: { ...(task.args as object), executable: "pwsh" } };
  if (task.register === "converge_named") return { name: task.name, "ansible.builtin.set_fact": { converge_named: { stdout: JSON.stringify(named) } } };
  if (planeCommand) {
    const { cmd, ...params } = planeCommand as { cmd: string };
    return { ...rest, "ansible.builtin.command": { ...params, cmd: cmd.replace(/^node --import \S+/, process.execPath) } };
  }
  return task;
}

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
  { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: sandboxGitEnv({ GIT_CONFIG_GLOBAL: "/dev/null" }) }).trim();

type Commits = { pin: string; ahead: string; trial: string };

function commitEmpty(cwd: string, message: string): string {
  git(cwd, "commit", "-q", "--allow-empty", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

/** A core whose `main` is `pin` then `ahead`, with a `trial` branch off `pin`, and a clone of it on `main` at `ahead`. */
function coreAndBox(dir: string): { core: string; box: string; commits: Commits } {
  const core = join(dir, "core");
  const box = join(dir, "box");
  git(dir, "init", "-q", "-b", "main", core);
  const pin = commitEmpty(core, "pin");
  git(core, "checkout", "-q", "-b", "trial");
  const trial = commitEmpty(core, "trial");
  git(core, "checkout", "-q", "main");
  const commits = { pin, trial, ahead: commitEmpty(core, "ahead") };
  git(dir, "clone", "-q", core, box);
  return { core, box, commits };
}

/** Runs the converge tasks on a box that `arrange` has put in a state, telling it to go to `target`. */
function converge({ arrange, target, extra = {} }: { arrange: (box: string, commits: Commits) => void; target: keyof Commits; extra?: Record<string, string> }) {
  const dir = mkdtempSync(join(tmpdir(), "converge-box-"));
  try {
    const { core, box, commits } = coreAndBox(dir);
    arrange(box, commits);
    const before = { head: git(box, "rev-parse", "HEAD"), main: spawnSync("git", ["rev-parse", "--verify", "--quiet", "refs/heads/main"], { cwd: box, encoding: "utf8" }).stdout.trim() };
    const playbook = join(dir, "play.json");
    const named = { pin: commits.pin, lsRemote: git(dir, "ls-remote", "--heads", core) };
    writeFileSync(playbook, JSON.stringify([{ hosts: "all", gather_facts: false, vars: { a11y_repo_path: box, a11y_repo_root: REPO_ROOT },
      tasks: convergeTasks().map((task) => runnableHere(task, named)) }]));
    const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", playbook, "-e", JSON.stringify({ ...extra, a11y_expected_commit: commits[target] })],
      { encoding: "utf8", env: sandboxGitEnv({ ANSIBLE_CONFIG: "", ANSIBLE_NOCOLOR: "1" }) });
    return { status: ran.status, out: `${ran.stdout}${ran.stderr}`, commits, before,
      after: { branch: git(box, "rev-parse", "--abbrev-ref", "HEAD"), head: git(box, "rev-parse", "HEAD"), main: git(box, "rev-parse", "refs/heads/main") } };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function assertOnMainAt(ran: ReturnType<typeof converge>, target: keyof Commits): void {
  assert.equal(ran.status, 0, ran.out);
  assert.deepEqual(ran.after, { branch: "main", head: ran.commits[target], main: ran.commits[target] });
}

const onTrialMain = (box: string, { trial }: Commits): void => { git(box, "reset", "-q", "--hard", trial); };
/** What a put-back from a detached control checkout left: HEAD detached at the pin, `main` still on the trial commit. */
const detachedAtPin = (box: string, commits: Commits): void => { onTrialMain(box, commits); git(box, "checkout", "-q", "--detach", commits.pin); };
const behind = (box: string, { pin }: Commits): void => { git(box, "reset", "-q", "--hard", pin); };

test("A11-948: a box on main at a trial commit is put back on main at the pin", NEEDS_TOOLS, () => {
  assertOnMainAt(converge({ arrange: onTrialMain, target: "pin" }), "pin");
});

test("A11-948: a box detached at the pin with main on the trial commit ends on main at the pin in ONE run", NEEDS_TOOLS, () => {
  assertOnMainAt(converge({ arrange: detachedAtPin, target: "pin" }), "pin");
});

test("A11-948: the same box, told a commit ahead of the pin, ends on main there", NEEDS_TOOLS, () => {
  assertOnMainAt(converge({ arrange: detachedAtPin, target: "ahead" }), "ahead");
});

test("A11-948: a box on a local trial branch ends on main at the pin", NEEDS_TOOLS, () => {
  const onTrialBranch = (box: string, { pin }: Commits): void => { git(box, "checkout", "-q", "trial"); git(box, "branch", "-q", "--force", "main", pin); };
  assertOnMainAt(converge({ arrange: onTrialBranch, target: "pin" }), "pin");
});

test("A11-948: a box with no local main gets one at the target", NEEDS_TOOLS, () => {
  const noMain = (box: string, { pin }: Commits): void => { git(box, "checkout", "-q", "--detach", pin); git(box, "branch", "-q", "-D", "main"); };
  assertOnMainAt(converge({ arrange: noMain, target: "ahead" }), "ahead");
});

test("A11-948: a control ref name handed to the play has no effect on the box", NEEDS_TOOLS, () => {
  for (const a11y_git_ref of ["HEAD", "control-only-branch"]) {
    assertOnMainAt(converge({ arrange: behind, target: "ahead", extra: { a11y_git_ref } }), "ahead");
  }
});

test("A11-948: a main holding a commit found nowhere else refuses the box, and nothing moves", NEEDS_TOOLS, () => {
  const unheld = (box: string, { pin }: Commits): void => {
    git(box, "commit", "-q", "--allow-empty", "-m", "committed on the box");
    git(box, "checkout", "-q", "--detach", pin);
  };
  const ran = converge({ arrange: unheld, target: "pin" });
  assert.notEqual(ran.status, 0, ran.out);
  assert.match(ran.out, /localhost's local main holds commits that exist nowhere else/);
  assert.deepEqual({ head: ran.after.head, main: ran.after.main }, ran.before);
});
