/**
 * THE JOB SERVICE MOVES BY VERSION FOLDERS (A11-1068): the host the `fleet-jobs-install-play*.test.ts` files run the real play on, by Ansible over a local
 * connection with a temporary folder for every path, against an `origin` made of this repository's own files. `corepack` and `systemctl` are stand-ins; the
 * `--check` the play runs is the real one. The only edits to the play are where it installs the unit and that it does not give it to root, which a test cannot.
 * `systemctl` answers at once, so the play waits no time between its tries.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxGitEnv } from "./git-safe-env.ts";
import { MODULES } from "./sandbox.fixture.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const skip = spawnSync("ansible-playbook", ["--version"]).status !== 0 && "ansible-playbook is not installed";
const TSX = createRequire(import.meta.url).resolve("tsx/esm");
export const UNIT = "a11y-fleet-jobs.service";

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

export function makeHost() {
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
    control_corepack: join(bin, "corepack"), fleet_jobs_retries: 2, fleet_jobs_delay: 0 };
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
export function playsThrough(host: ReturnType<typeof makeHost>): void {
  const run = host.play();
  assert.equal(run.status, 0, run.output);
}

export async function onHost(body: (host: ReturnType<typeof makeHost>) => void | Promise<void>): Promise<void> {
  const host = makeHost();
  try { await body(host); } finally { host.dispose(); }
}
