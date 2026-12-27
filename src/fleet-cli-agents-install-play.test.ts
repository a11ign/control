/**
 * THE `fleet` COMMAND MOVES BY VERSION FOLDERS (A11-1068): the real play, run by Ansible over a local connection in a temporary home, against an `origin` made of this
 * repository's own files. `corepack` and the `ssh` route to the control machine are stand-ins; the CLI the play installs and reads back is the real one.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxGitEnv } from "./checkout-follow/git-safe-env.ts";
import { removeOldVersions } from "./checkout-follow/old-versions.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const skip = spawnSync("ansible-playbook", ["--version"]).status !== 0 && "ansible-playbook is not installed";
const JOB = "fj-20261227T100000Z-01fa9a";
/** The packages the CLI imports: this repository's own, or those of the core that lays this package, which has them higher up. */
const MODULES = (() => {
  for (let dir = ROOT; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "node_modules/@a11ign/screenreader-fleet")) || dirname(dir) === dir) return join(dir, "node_modules");
  }
})();

function makeHost() {
  const root = mkdtempSync(join(tmpdir(), "fleet-cli-install-"));
  const at = (...names: string[]) => join(root, ...names);
  const origin = at("origin"), home = at("home"), bin = at("bin");
  const link = join(home, ".atomaut/fleet-cli"), versions = join(home, ".atomaut/fleet-cli-versions"), wrapper = join(home, ".local/bin/fleet");
  for (const dir of [origin, bin, join(home, ".atomaut")]) mkdirSync(dir, { recursive: true });

  const git = (cwd: string, ...args: string[]): string => {
    const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", env: sandboxGitEnv() });
    if (done.status !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr}`);
    return done.stdout.trim();
  };
  const commit = (files: Record<string, string>): string => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(origin, name), text);
    git(origin, "add", "-A");
    git(origin, "commit", "--quiet", "--allow-empty", "-m", "x");
    return git(origin, "rev-parse", "HEAD");
  };
  git(origin, "init", "--quiet", "-b", "main");
  for (const name of ["src", "ansible/ansible.cfg", "ansible/fleet-cli-agents-install.yml", "ansible/tasks", "ansible/group_vars", "pnpm-lock.yaml"]) {
    cpSync(join(ROOT, name), join(origin, name), { recursive: true });
  }
  // Its own manifest: a core that lays this package drops the pin from this repository's.
  writeFileSync(join(origin, "package.json"), `{"type":"module","packageManager":"pnpm@10.0.0"}\n`);
  writeFileSync(join(origin, ".gitignore"), "node_modules\n");
  commit({});

  const program = (name: string, script: string): void => { writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, name), 0o755); };
  program("corepack", `[ "$1 $2" = "pnpm install" ] || exit 0\n[ -e ${at("install-fails")} ] && { echo ' ERR_PNPM_NO_MATCH  no such version'; exit 1; }\nln -sfn ${MODULES} node_modules`);
  const view = (state: string) => JSON.stringify({ id: JOB, state, total: 1, done: state === "done" ? 1 : 0, failed: 0, skipped: 0, dropped: [], results: { location: "x", fetch: "y" } });
  writeFileSync(at("job.json"), view("running"));
  // The remote command is the last argument.
  program("ssh", `for last; do :; done\ncase "$last" in\n*lease-list*) echo '{"leases":[],"queue":[]}' ;;\n*fleet-box-status*) echo '{"boxAlerts":[]}' ;;\n`
    + `*"'status'"*) echo polled >> ${at("polls")}; cat ${at("job.json")} ;;\n*) echo "unexpected: $last" >&2; exit 1 ;;\nesac`);
  // Fails a command run through the link, and nothing run by a version folder's own path.
  program("node", `case "$1" in */.atomaut/fleet-cli/src/*) [ -e ${at("wrapper-fails")} ] && { echo broken >&2; exit 1; } ;; esac\nexec ${process.execPath} "$@"`);

  const env = { ...sandboxGitEnv(), PATH: `${bin}:${process.env.PATH}`, HOME: home, ANSIBLE_HOME: at("ansible-home"), ANSIBLE_LOCAL_TEMP: at("ansible-tmp"),
    A11Y_CONTROL_HOST: "192.0.2.1", A11Y_PVE_KEY: "/dev/null" };
  /** Run the play; `from` is the `ansible/` folder it is started in. */
  const play = (from: string = join(ROOT, "ansible"), extra: string[] = []) => {
    const run = spawnSync("ansible-playbook", ["-e", `fleet_cli_repo_url=${origin}`, "-e", `fleet_cli_corepack=${join(bin, "corepack")}`, ...extra, "fleet-cli-agents-install.yml"],
      { cwd: from, encoding: "utf8", env: { ...env, ANSIBLE_CONFIG: join(from, "ansible.cfg") }, timeout: 5 * 60_000 });
    return { status: run.status, output: `${run.stdout}${run.stderr}` };
  };
  return {
    root, origin, home, link, versions, wrapper, env, at, git, commit, play,
    /** The host as it was before versions had folders: a clone at the command's path. */
    oldCheckout: () => git(root, "clone", "--quiet", origin, link),
    folder: (commitId: string) => join(versions, "versions", commitId),
    folders: () => readdirSync(join(versions, "versions"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(),
    jobEnds: () => writeFileSync(at("job.json"), view("done")),
    fail: (what: "install" | "wrapper", on = true) => { if (on) writeFileSync(at(`${what}-fails`), ""); else rmSync(at(`${what}-fails`), { force: true }); },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

async function onHost(body: (host: ReturnType<typeof makeHost>) => void | Promise<void>): Promise<void> {
  const host = makeHost();
  try { await body(host); } finally { host.dispose(); }
}

test("the first run turns a real checkout into a link to a version folder, keeps the checkout, and a second run changes nothing", { skip }, () => onHost((host) => {
  host.oldCheckout();
  const old = host.git(host.link, "rev-parse", "HEAD");
  const next = host.commit({ "other.txt": "x" });
  const first = host.play();
  assert.equal(first.status, 0, first.output);
  assert.ok(lstatSync(host.link).isSymbolicLink());
  assert.equal(readlinkSync(host.link), host.folder(next));
  assert.deepEqual(host.folders(), [`before-${old}`, next].sort());
  assert.equal(host.git(host.link, "rev-parse", "HEAD"), next);
  assert.equal(host.git(host.link, "rev-parse", "origin/main"), next, "the updater reads how far behind it is from this name");
  assert.match(readFileSync(host.wrapper, "utf8"), /exec node "\$HOME\/\.atomaut\/fleet-cli\/src\/fleet-jobs\/cli\.ts"/);
  const second = host.play();
  assert.equal(second.status, 0, second.output);
  assert.match(second.output, /localhost\s+: ok=\d+\s+changed=0 /, second.output);
  assert.equal(readlinkSync(host.link), host.folder(next));
}));

test("a `fleet job wait` that began before the switch ends well after it, on the version it started with (A11-1068 Done-when 2)", { skip }, () => onHost(async (host) => {
  assert.equal(host.play().status, 0);
  const old = realpathSync(host.link);
  let output = "";
  const wait = spawn(host.wrapper, ["job", "wait", JOB, "--timeout", "4m"], { env: host.env, stdio: ["ignore", "pipe", "pipe"] });
  wait.stdout.on("data", (text) => { output += String(text); });
  wait.stderr.on("data", (text) => { output += String(text); });
  const ended = new Promise<number | null>((resolve) => { wait.on("close", resolve); });
  try {
    for (let tries = 0; !existsSync(host.at("polls")) && tries < 600; tries++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(existsSync(host.at("polls")), `the wait has asked once: ${output}`);
    host.commit({ "other.txt": "x" });
    const moved = host.play();
    assert.equal(moved.status, 0, moved.output);
    assert.notEqual(realpathSync(host.link), old);
    removeOldVersions({ link: host.link, root: host.versions });
    assert.equal(wait.exitCode, null, "the wait is still under way after the switch");
    assert.ok(existsSync(join(old, "src/fleet-jobs/cli.ts")), "its version is still there");
    host.jobEnds();
    assert.equal(await ended, 0, output);
    assert.match(output, new RegExp(`${JOB} done`));
  } finally { wait.kill("SIGKILL"); }
}));

test("a failed install leaves the link on the old version and no new folder behind (A11-1068 Done-when 3)", { skip }, () => onHost((host) => {
  assert.equal(host.play().status, 0);
  const [old, before] = [readlinkSync(host.link), host.folders()];
  host.commit({ "other.txt": "x" });
  host.fail("install");
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /could not be built/);
  assert.deepEqual([readlinkSync(host.link), host.folders()], [old, before]);
  assert.equal(host.git(join(host.versions, "repo.git"), "worktree", "list").split("\n").length, 2, "the bare repository and the one version");
}));

test("a version whose CLI fails its read-back is never switched to, and its folder is removed", { skip }, () => onHost((host) => {
  assert.equal(host.play().status, 0);
  const [old, before] = [readlinkSync(host.link), host.folders()];
  host.commit({ "src/fleet-jobs/cli.ts": "console.error('usage: fleet job status'); process.exit(2);\n" });
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /failed its read-back, so \S+ was not moved to it/);
  assert.deepEqual([readlinkSync(host.link), host.folders()], [old, before]);
}));

test("when the command fails through the link, the link goes back and the play names both commits", { skip }, () => onHost((host) => {
  assert.equal(host.play().status, 0);
  const old = host.git(host.link, "rev-parse", "HEAD");
  const next = host.commit({ "other.txt": "x" });
  host.fail("wrapper");
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.equal(readlinkSync(host.link), host.folder(old));
  assert.match(run.output, new RegExp(`failed its read-back on ${next}[\\s\\S]*switched back to ${old}`));
}));

test("a rerun on the version already in use says there is none to go back to, not that it switched back", { skip }, () => onHost((host) => {
  assert.equal(host.play().status, 0);
  const inUse = readlinkSync(host.link);
  host.fail("wrapper");
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.equal(readlinkSync(host.link), inUse);
  assert.match(run.output, /was not moved: there is no other version before it/);
  assert.doesNotMatch(run.output, /was switched back to/);
}));

test("on the first run, a command that fails through the link goes back to the checkout that was there", { skip }, () => onHost((host) => {
  host.oldCheckout();
  const old = host.git(host.link, "rev-parse", "HEAD");
  host.commit({ "other.txt": "x" });
  host.fail("wrapper");
  assert.notEqual(host.play().status, 0);
  assert.equal(readlinkSync(host.link), host.folder(`before-${old}`));
  assert.equal(host.git(host.link, "rev-parse", "HEAD"), old);
}));

test("a branch asked for by hand is what the command runs, and origin/main still says where main is", { skip }, () => onHost((host) => {
  assert.equal(host.play().status, 0);
  host.git(host.origin, "checkout", "--quiet", "-b", "fix");
  const branch = host.commit({ "fix.txt": "x" });
  host.git(host.origin, "checkout", "--quiet", "main");
  const main = host.commit({ "other.txt": "x" });
  const run = host.play(undefined, ["-e", "fleet_cli_ref=fix"]);
  assert.equal(run.status, 0, run.output);
  assert.deepEqual([host.git(host.link, "rev-parse", "HEAD"), host.git(host.link, "rev-parse", "origin/main")], [branch, main]);
}));

test("a build that was cut short is built again", { skip }, () => onHost((host) => {
  assert.equal(host.play().status, 0);
  const next = host.commit({ "other.txt": "x" });
  host.fail("install");
  assert.notEqual(host.play().status, 0);
  host.fail("install", false);
  mkdirSync(host.folder(next), { recursive: true });
  writeFileSync(join(host.folder(next), "half"), "x");
  writeFileSync(`${host.folder(next)}.left`, "2026-01-01T00:00:00.000Z\n");
  const run = host.play();
  assert.equal(run.status, 0, run.output);
  assert.equal(readlinkSync(host.link), host.folder(next));
  assert.deepEqual([existsSync(join(host.folder(next), "half")), existsSync(join(host.folder(next), ".a11y-ready")), existsSync(`${host.folder(next)}.left`)], [false, true, false]);
}));

test("the play started from inside the old checkout, as the updater before A11-1068 starts it, still makes the first move", { skip }, () => onHost((host) => {
  host.oldCheckout();
  const next = host.commit({ "other.txt": "x" });
  const staging = join(host.link, ".git/a11y-follow-staging");
  cpSync(join(ROOT, "ansible"), join(staging, "ansible"), { recursive: true, filter: (from) => dirname(from) !== join(ROOT, "ansible") || !from.endsWith("inventory.yml") });
  const run = host.play(join(staging, "ansible"));
  assert.equal(run.status, 0, run.output);
  assert.equal(readlinkSync(host.link), host.folder(next));
  assert.match(readFileSync(host.wrapper, "utf8"), /cli\.ts/);
}));

test("a checkout that is not control's is refused and left where it is", { skip }, () => onHost((host) => {
  host.oldCheckout();
  host.git(host.link, "remote", "set-url", "origin", "https://example.com/other.git");
  assert.notEqual(host.play().status, 0);
  assert.ok(!lstatSync(host.link).isSymbolicLink());
  assert.ok(!existsSync(host.versions));
}));
