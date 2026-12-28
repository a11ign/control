/**
 * THE JOB SERVICE MOVES BY VERSION FOLDERS (A11-1068): the real play, run by Ansible over a local connection with a temporary folder for every path, against an
 * `origin` made of this repository's own files. `corepack` and `systemctl` are stand-ins; the `--check` the play runs is the real one. The only edits to the play are
 * where it installs the unit and that it does not give it to root, which a test cannot.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxGitEnv } from "./git-safe-env.ts";
import { MODULES } from "./sandbox.fixture.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const skip = spawnSync("ansible-playbook", ["--version"]).status !== 0 && "ansible-playbook is not installed";
const TSX = createRequire(import.meta.url).resolve("tsx/esm");
const UNIT = "a11y-fleet-jobs.service";

/** A play killed just before or just after the link is renamed, which no task after the switch can see to: `cut-before-switch` and `cut-after-switch` ask for it. */
function cutsAroundTheRename(switchFile: string, at: (name: string) => string): void {
  let switching = readFileSync(switchFile, "utf8");
  for (const [line, flag, where] of [['ln -sfn "$TO" "$LINK.next"', "cut-before-switch", "before"], ['mv -T "$LINK.next" "$LINK"', "cut-after-switch", "after"]] as const) {
    assert.ok(switching.includes(line), line);
    const cut = `if [ -e ${at(flag)} ]; then rm ${at(flag)}; exit 1; fi`;
    switching = switching.replace(line, where === "before" ? `${cut}\n      ${line}` : `${line}\n      ${cut}`);
  }
  writeFileSync(switchFile, switching);
}

function makeHost() {
  const root = mkdtempSync(join(tmpdir(), "fleet-jobs-install-"));
  const at = (...names: string[]) => join(root, ...names);
  const origin = at("origin"), bin = at("bin"), units = at("units"), store = at("store"), link = at("fleet-jobs"), versions = at("fleet-jobs-versions");
  for (const dir of [origin, bin, units, store, at("home")]) mkdirSync(dir);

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
  for (const name of ["src", "ansible/ansible.cfg", "ansible/fleet-jobs-install.yml", "ansible/tasks", "ansible/group_vars", `ansible/files/${UNIT}`, "pnpm-lock.yaml"]) {
    cpSync(join(ROOT, name), join(origin, name), { recursive: true });
  }
  const playFile = join(origin, "ansible/fleet-jobs-install.yml");
  writeFileSync(playFile, readFileSync(playFile, "utf8").replaceAll("/etc/systemd/system/", `${units}/`).replace(/\n +owner: root\n +group: root/g, ""));
  cutsAroundTheRename(join(origin, "ansible/tasks/switch-version.yml"), at);
  writeFileSync(join(origin, "package.json"), `{"type":"module","packageManager":"pnpm@10.0.0"}\n`);
  writeFileSync(join(origin, ".gitignore"), "node_modules\n");
  commit({});

  const program = (name: string, script: string): void => { writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, name), 0o755); };
  program("corepack", `[ "$1 $2" = "pnpm install" ] || exit 0\n[ -e ${at("install-fails")} ] && { echo ' ERR_PNPM_NO_MATCH  no such version'; exit 1; }\nln -sfn ${MODULES} node_modules`);
  // A restart starts the service from the folder the link names: it writes its heartbeat, unless that commit is one that dies at its start.
  program("systemctl", `echo "$*" >> ${at("systemctl")}
case "$1" in
  restart)
    commit=$(git -C ${link} rev-parse HEAD)
    if [ -e ${at("dies-")}"$commit" ]; then echo auto-restart > ${at("substate")}; exit 0; fi
    echo running > ${at("substate")}
    now=$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)
    printf '{"commit":"%s","startedAt":"%s","heartbeatAt":"%s"}' "$commit" "$now" "$now" > ${store}/service.json ;;
  show) cat ${at("substate")} 2>/dev/null || echo dead ;;
esac`);

  const env = { ...sandboxGitEnv(), PATH: `${bin}:${process.env.PATH}`, HOME: at("home"), ANSIBLE_HOME: at("ansible-home"), ANSIBLE_LOCAL_TEMP: at("ansible-tmp"),
    // A local connection finds `~` in the password database, not in HOME, so without this a run writes in the real one.
    ANSIBLE_REMOTE_TEMP: at("ansible-remote-tmp"),
    A11Y_PVE_KEY: "/dev/null",
    // East of UTC: a heartbeat's time read as local time there is an hour old.
    TZ: "Europe/Berlin" };
  const vars = { fleet_jobs_repo_url: origin, fleet_jobs_checkout: link, fleet_jobs_store: store, control_tsx_loader: TSX, control_node: process.execPath,
    control_corepack: join(bin, "corepack"), fleet_jobs_retries: 2, fleet_jobs_delay: 1 };
  /** Run the play as the updater does, with its inventory; `from` is the `ansible/` folder it is started in. */
  const play = (from: string = join(origin, "ansible"), extra: Record<string, unknown> = {}) => {
    const run = spawnSync("ansible-playbook", ["-i", join(ROOT, "src/checkout-follow/this-control-machine.ini"), "-e", JSON.stringify({ ...vars, ...extra }), "fleet-jobs-install.yml"],
      { cwd: from, encoding: "utf8", env: { ...env, ANSIBLE_CONFIG: join(from, "ansible.cfg") }, timeout: 5 * 60_000 });
    return { status: run.status, output: `${run.stdout}${run.stderr}` };
  };
  return {
    root, origin, link, versions, store, at, git, commit, play,
    /** The host as it was before versions had folders: a clone at the service's path, with the service running from it. */
    oldCheckout: () => {
      git(root, "clone", "--quiet", origin, link);
      writeFileSync(at("substate"), "running\n");
      return git(link, "rev-parse", "HEAD");
    },
    folder: (commitId: string) => join(versions, "versions", commitId),
    folders: () => readdirSync(join(versions, "versions"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(),
    unit: () => readFileSync(join(units, UNIT), "utf8"),
    unitIsInstalled: () => { cpSync(join(origin, "ansible/files", UNIT), join(units, UNIT)); chmodSync(join(units, UNIT), 0o644); },
    beat: () => JSON.parse(readFileSync(join(store, "service.json"), "utf8")) as { commit: string },
    saysItRuns: (commitId: string) => writeFileSync(join(store, "service.json"), JSON.stringify({ commit: commitId, startedAt: "2026-01-01T00:00:00.000Z", heartbeatAt: new Date().toISOString() })),
    systemctl: (verb: string) => (existsSync(at("systemctl")) ? readFileSync(at("systemctl"), "utf8") : "").split("\n").filter((line) => line.split(" ")[0] === verb).length,
    dies: (commitId: string) => writeFileSync(at(`dies-${commitId}`), ""),
    cut: (where: "before" | "after") => writeFileSync(at(`cut-${where}-switch`), ""),
    /** A running job in the store, unfinished. */
    runningJob: () => cpSync(join(ROOT, "src/fleet-jobs/fixtures/store-versions/v4-each-box"), join(store, "fj-20261227T100000Z-000005"), { recursive: true }),
    failInstall: () => writeFileSync(at("install-fails"), ""),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** A run that has to succeed, with what Ansible said when it does not. */
function playsThrough(host: ReturnType<typeof makeHost>): void {
  const run = host.play();
  assert.equal(run.status, 0, run.output);
}

async function onHost(body: (host: ReturnType<typeof makeHost>) => void | Promise<void>): Promise<void> {
  const host = makeHost();
  try { await body(host); } finally { host.dispose(); }
}

test("the first run turns the checkout into a link, restarts the service once, and a second run changes and restarts nothing", { skip }, () => onHost((host) => {
  const old = host.oldCheckout();
  const next = host.commit({ "other.txt": "x" });
  host.saysItRuns(old);
  const first = host.play();
  assert.equal(first.status, 0, first.output);
  assert.ok(lstatSync(host.link).isSymbolicLink());
  assert.equal(readlinkSync(host.link), host.folder(next));
  assert.deepEqual(host.folders(), [`before-${old}`, next].sort());
  assert.deepEqual([host.systemctl("restart"), host.systemctl("stop"), host.beat().commit], [1, 0, next]);
  assert.match(host.unit(), /^ExecStart=.*\/root\/fleet-jobs\/src\/fleet-jobs\/service\.ts$/m);
  const second = host.play();
  assert.equal(second.status, 0, second.output);
  assert.equal(host.systemctl("restart"), 1, "what runs is what the link names");
}));

test("a first move restarts the service even when the commit it says it runs is the one put in place", { skip }, () => onHost((host) => {
  const old = host.oldCheckout();
  host.saysItRuns(old);
  // Installed and unchanged too, so that only the move asks for the restart.
  host.unitIsInstalled();
  const run = host.play();
  assert.equal(run.status, 0, run.output);
  assert.equal(host.systemctl("restart"), 1, "it runs from the folder that was renamed");
}));

test("the play started from inside the checkout, as the updater starts it, makes the first move", { skip }, () => onHost((host) => {
  host.oldCheckout();
  const next = host.commit({ "other.txt": "x" });
  const staging = join(host.link, ".git/a11y-follow-staging");
  cpSync(join(host.origin, "ansible"), join(staging, "ansible"), { recursive: true });
  const run = host.play(join(staging, "ansible"));
  assert.equal(run.status, 0, run.output);
  assert.equal(readlinkSync(host.link), host.folder(next));
  assert.equal(host.beat().commit, next);
}));

test("a checkout that is not control's is refused and left where it is", { skip }, () => onHost((host) => {
  host.oldCheckout();
  host.git(host.link, "remote", "set-url", "origin", "https://example.com/other.git");
  assert.notEqual(host.play().status, 0);
  assert.ok(!lstatSync(host.link).isSymbolicLink());
  assert.ok(!existsSync(host.versions));
  assert.equal(host.systemctl("restart"), 0);
}));

/** A host with the service on a version, and what must still be so after a move that was refused. */
function running(host: ReturnType<typeof makeHost>) {
  playsThrough(host);
  const [old, folders, commit] = [readlinkSync(host.link), host.folders(), host.beat().commit];
  return {
    commit,
    untouched: (output: string) => {
      assert.deepEqual([readlinkSync(host.link), host.folders(), host.beat().commit], [old, folders, commit], output);
      assert.equal(host.systemctl("restart"), 1, "nothing was restarted");
    },
  };
}

test("a failed install leaves the old version in use and restarts nothing (A11-1068 Done-when 3)", { skip }, () => onHost((host) => {
  const before = running(host);
  host.commit({ "other.txt": "x" });
  host.failInstall();
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /could not be built/);
  before.untouched(run.output);
}));

test("a version that cannot read an unfinished job never replaces the one that can", { skip }, () => onHost((host) => {
  const before = running(host);
  const id = "fj-20261227T100000Z-000001";
  mkdirSync(join(host.store, id));
  writeFileSync(join(host.store, id, "request.json"), JSON.stringify({ version: 99, id }));
  host.commit({ "other.txt": "x" });
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /was not put in place/);
  assert.match(run.output, new RegExp(`${id}: request\\.json is store version 99`));
  before.untouched(run.output);
}));

test("a version whose service has no --check is refused and never run: it would start as a second writer", { skip }, () => onHost((host) => {
  const before = running(host);
  const started = host.at("started-anyway");
  host.commit({ "src/fleet-jobs/service.ts": `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(started)}, "");\n` });
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /has no --check/);
  assert.ok(!existsSync(started));
  before.untouched(run.output);
}));

test("a version that gives no heartbeat is switched back from, unit file and all, and the old one restarted (A11-1068 Done-when 3)", { skip }, () => onHost((host) => {
  const before = running(host);
  const [old, unit] = [readlinkSync(host.link), host.unit()];
  const next = host.commit({ [`ansible/files/${UNIT}`]: `${unit}# a unit the service cannot start under\n` });
  host.dies(next);
  const run = host.play(undefined);
  assert.notEqual(run.status, 0);
  assert.equal(readlinkSync(host.link), old);
  assert.equal(host.beat().commit, before.commit);
  assert.equal(host.unit(), unit);
  assert.deepEqual([host.systemctl("restart"), host.systemctl("reset-failed")], [3, 1]);
  assert.match(run.output, new RegExp(`did not come up on ${next}[\\s\\S]*switched back to ${before.commit}`));
}));

test("on the first move, a version that gives no heartbeat goes back to the checkout that was there", { skip }, () => onHost((host) => {
  const old = host.oldCheckout();
  const next = host.commit({ "other.txt": "x" });
  host.dies(next);
  assert.notEqual(host.play().status, 0);
  assert.equal(readlinkSync(host.link), host.folder(`before-${old}`));
  assert.equal(host.beat().commit, old);
}));

test("with no version before it, a service that does not come up is said to have none to go back to", { skip }, () => onHost((host) => {
  host.dies(host.git(host.origin, "rev-parse", "HEAD"));
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /there is no version before it to go back to/);
  assert.equal(host.systemctl("restart"), 1);
}));

test("a play that was cut short after the switch restarts the service on its next run", { skip }, () => onHost((host) => {
  playsThrough(host);
  const old = host.beat().commit;
  const next = host.commit({ "other.txt": "x" });
  playsThrough(host);
  host.saysItRuns(old);
  const run = host.play();
  assert.equal(run.status, 0, run.output);
  assert.deepEqual([host.systemctl("restart"), host.beat().commit], [3, next]);
}));

test("a service whose loop has stopped beating fails the read-back", { skip }, () => onHost((host) => {
  playsThrough(host);
  writeFileSync(join(host.store, "service.json"), JSON.stringify({ commit: host.beat().commit, startedAt: "2026-01-01T00:00:00.000Z", heartbeatAt: new Date(Date.now() - 120_000).toISOString() }));
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /heartbeat in \S+ is older than 30 s/);
}));

test("a rerun after a play that was cut short at the switch still goes back to the version that had come up", { skip }, () => onHost((host) => {
  playsThrough(host);
  const [old, commit] = [readlinkSync(host.link), host.beat().commit];
  const next = host.commit({ "other.txt": "x" });
  // As the killed run left it: the version built, written down and linked, and the service still the old one.
  playsThrough(host);
  writeFileSync(join(host.versions, "unproven"), `${old}\n`);
  host.saysItRuns(commit);
  host.dies(next);
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.equal(readlinkSync(host.link), old, run.output);
  assert.equal(host.beat().commit, commit);
  assert.ok(!existsSync(join(host.versions, "unproven")));
}));

test("a version that came up leaves nothing written down to go back to", { skip }, () => onHost((host) => {
  playsThrough(host);
  host.commit({ "other.txt": "x" });
  playsThrough(host);
  assert.ok(!existsSync(join(host.versions, "unproven")));
}));

test("a service that does not say it drains is not moved while a job runs, and nothing is touched", { skip }, () => onHost((host) => {
  const old = host.oldCheckout();
  host.saysItRuns(old);
  host.runningJob();
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /was not put in place.*does not say it keeps its boxes booked.*fj-20261227T100000Z-000005/s);
  assert.equal(host.systemctl("restart"), 0);
  assert.ok(!lstatSync(host.link).isSymbolicLink(), "the checkout is still there");
  assert.equal(host.git(host.link, "rev-parse", "HEAD"), old);
}));

test("a service that says it drains is moved while a job runs", { skip }, () => onHost((host) => {
  playsThrough(host);
  const next = host.commit({ "other.txt": "x" });
  writeFileSync(join(host.store, "service.json"), JSON.stringify({ commit: host.beat().commit, startedAt: "2026-01-01T00:00:00.000Z", heartbeatAt: new Date().toISOString(), drains: true }));
  host.runningJob();
  playsThrough(host);
  assert.equal(host.beat().commit, next);
}));

const FROM = [["a version folder", (host: ReturnType<typeof makeHost>) => { playsThrough(host); return host.commit({ "other.txt": "x" }); }],
  ["the checkout that was there", (host: ReturnType<typeof makeHost>) => { host.oldCheckout(); return host.commit({ "other.txt": "x" }); }]] as const;
for (const [from, start] of FROM) {
  for (const where of ["before", "after"] as const) {
    test(`a play killed just ${where} it moves the link from ${from} still goes back to a service that starts`, { skip }, () => onHost((host) => {
      const next = start(host);
      const before = host.git(host.link, "rev-parse", "HEAD");
      host.saysItRuns(before);
      host.cut(where);
      assert.notEqual(host.play().status, 0);
      assert.equal(host.git(host.link, "rev-parse", "HEAD"), where === "after" ? next : before);
      host.dies(next);
      const run = host.play();
      assert.notEqual(run.status, 0);
      assert.equal(host.git(host.link, "rev-parse", "HEAD"), before, run.output);
      assert.equal(host.beat().commit, before);
    }));
  }
}

test("a newer commit after a play that was cut short still goes back to the last version that came up, not to the unproven one", { skip }, () => onHost((host) => {
  playsThrough(host);
  const before = host.beat().commit;
  host.commit({ "other.txt": "x" });
  host.cut("after");
  assert.notEqual(host.play().status, 0);
  host.dies(host.commit({ "other.txt": "y" }));
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.equal(host.git(host.link, "rev-parse", "HEAD"), before, run.output);
}));

test("a service that is not running is moved whatever the store holds: there is nothing to stop", { skip }, () => onHost((host) => {
  host.oldCheckout();
  host.runningJob();
  writeFileSync(host.at("substate"), "dead\n");
  playsThrough(host);
}));

test("a record whose link never moved does no harm: it is written over", { skip }, () => onHost((host) => {
  playsThrough(host);
  const [old, before] = [readlinkSync(host.link), host.beat().commit];
  writeFileSync(join(host.versions, "unproven"), `${host.folder("never-built")}\n`);
  host.dies(host.commit({ "other.txt": "x" }));
  assert.notEqual(host.play().status, 0);
  assert.equal(readlinkSync(host.link), old);
  assert.equal(host.beat().commit, before);
}));

test("a service that is not running is started though the version did not move", { skip }, () => onHost((host) => {
  playsThrough(host);
  writeFileSync(host.at("substate"), "dead\n");
  const run = host.play();
  assert.equal(run.status, 0, run.output);
  assert.equal(host.systemctl("restart"), 2);
}));
