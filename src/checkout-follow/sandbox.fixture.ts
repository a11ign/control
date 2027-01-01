/**
 * A real `origin` with `main`, a checkout of it that carries this folder's own program, and stand-ins first on PATH for what a test must not run: corepack, systemctl and
 * ansible-playbook. Each writes a line to `calls`; what the corepack line says HEAD was, it read when it ran.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxGitEnv } from "./git-safe-env.ts";
import type { FollowState } from "./state.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** The packages a copy of this source imports from: this repository's own, or those of the core that lays this package, which has them higher up. */
export const MODULES = (() => {
  for (let dir = ROOT; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "node_modules/@a11ign/screenreader-fleet")) || dirname(dir) === dir) return join(dir, "node_modules");
  }
})();
export const lockfile = (version: number): string => `lockfileVersion: '9.0'\n# packages ${version}\n`;

export type Sandbox = ReturnType<typeof makeSandbox>;

export function makeSandbox() {
  const root = mkdtempSync(join(tmpdir(), "checkout-follow-"));
  const at = (...names: string[]) => join(root, ...names);
  const origin = at("origin"), checkout = at("checkout"), bin = at("bin"), calls = at("calls"), stateDir = at("state");
  for (const dir of [origin, bin, at("home")]) mkdirSync(dir);

  const git = (cwd: string, ...args: string[]): string => {
    const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", env: sandboxGitEnv() });
    if (done.status !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr}`);
    return done.stdout.trim();
  };
  /** Commit these files; `when` is the commit's time, for how long a checkout has been behind. */
  const commit = (cwd: string, files: Record<string, string>, when: Date = new Date()): string => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
    git(cwd, "add", "-A");
    const stamp = when.toISOString();
    const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "x"],
      { cwd, encoding: "utf8", env: { ...sandboxGitEnv(), GIT_COMMITTER_DATE: stamp, GIT_AUTHOR_DATE: stamp } });
    if (done.status !== 0) throw new Error(done.stderr);
    return git(cwd, "rev-parse", "HEAD");
  };

  const program = (name: string, script: string): void => { writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`); chmodSync(join(bin, name), 0o755); };
  const installs = ({ fails = false, then = "" }: { fails?: boolean; then?: string } = {}): void => program("corepack",
    `echo "corepack $* in \${PWD##*/} at $(git -C ${checkout} rev-parse HEAD)" >> ${calls}\n${then}\n${fails ? "echo ' ERR_PNPM_NO_MATCH  no such version'; exit 1" : "sleep 0.3; mkdir node_modules && cp pnpm-lock.yaml node_modules/installed"}`);
  const plays = ({ running = "", unreadable = false }: { running?: string; unreadable?: boolean } = {}): void => program("systemctl",
    `echo "systemctl $*" >> ${calls}\n${unreadable ? "exit 1" : `printf '%s' '${running}'`}`);
  /** The stand-in play moves the checkout to `main`, as the two real ones do, unless it is told not to. */
  const playbook = ({ fails = false, moves = true, killsItsCaller = false }: { fails?: boolean; moves?: boolean; killsItsCaller?: boolean } = {}): void => program("ansible-playbook",
    `echo "ansible-playbook $* (laid: $(cat ansible/play.yml)) from $(git -C ${checkout} rev-parse HEAD)" >> ${calls}\n${moves ? `git -C ${checkout} merge --quiet --ff-only origin/main` : ":"}\n${killsItsCaller ? "kill -9 $PPID" : ""}\n${fails ? "printf 'fatal: [x]: FAILED! =>\\n    msg: the heartbeat is old\\n'; exit 2" : ""}`);

  git(origin, "init", "--quiet", "-b", "main");
  mkdirSync(join(origin, "src"));
  mkdirSync(join(origin, "ansible"));
  cpSync(HERE, join(origin, "src/checkout-follow"), { recursive: true });
  commit(origin, { ".gitignore": "node_modules/\nruns/\n", "package.json": `{"type":"module"}\n`, "pnpm-lock.yaml": lockfile(1), "ansible/play.yml": "old\n" });
  git(root, "clone", "--quiet", origin, checkout);
  /** The checkout as a follow leaves it: its packages, and the mark that says which lockfile they are of. */
  const havePackages = (version: number): void => {
    mkdirSync(join(checkout, "node_modules"), { recursive: true });
    writeFileSync(join(checkout, "node_modules/installed"), lockfile(version));
    writeFileSync(join(checkout, "node_modules/.a11y-lockfile"), `${createHash("sha256").update(lockfile(version)).digest("hex")}\n`);
  };
  havePackages(1);
  installs(); plays(); playbook();

  const env = { ...sandboxGitEnv(), PATH: `${bin}:${process.env.PATH}`, HOME: at("home"), A11Y_CHECKOUT_FOLLOW_DIR: stateDir,
    // The jobs copy reads the job store: never this host's own.
    A11Y_FLEET_JOBS_DIR: at("store") };
  const FOLLOW = [join(checkout, "src/checkout-follow/follow.ts")];
  return {
    root, origin, checkout, commit, git, program, installs, plays, playbook, havePackages, env,
    /** Run the program the way a unit does: its own process, from the checkout it moves. */
    follow: () => { const { status, stdout, stderr } = spawnSync(process.execPath, FOLLOW, { cwd: root, encoding: "utf8", env }); return { status, stdout, stderr }; },
    followInBackground: () => new Promise<number | null>((ended) => { spawn(process.execPath, FOLLOW, { cwd: root, env, stdio: "ignore" }).on("close", ended); }),
    /** Let the next follow fetch: a fetch within the last minute is not repeated. */
    forgetFetch: () => rmSync(join(checkout, ".git/FETCH_HEAD"), { force: true }),
    head: () => git(checkout, "rev-parse", "HEAD"),
    packages: () => { const path = join(checkout, "node_modules/installed"); return existsSync(path) ? readFileSync(path, "utf8") : null; },
    calls: (name: string) => (existsSync(calls) ? readFileSync(calls, "utf8") : "").split("\n").filter((line) => line.startsWith(`${name} `)),
    statePath: (copy: string) => join(stateDir, `${copy}.json`),
    state: (copy = "control") => JSON.parse(readFileSync(join(stateDir, `${copy}.json`), "utf8")) as FollowState,
    writeState: (state: FollowState) => { mkdirSync(stateDir, { recursive: true }); writeFileSync(join(stateDir, `${state.copy}.json`), JSON.stringify(state)); },
    leftovers: () => existsSync(join(checkout, ".git/a11y-follow-staging")) || git(checkout, "status", "--porcelain") !== "",
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** Run `body` in a sandbox, and remove it afterwards. */
export async function inSandbox(body: (sandbox: Sandbox) => void | Promise<void>): Promise<void> {
  const sandbox = makeSandbox();
  try { await body(sandbox); } finally { sandbox.dispose(); }
}

/** Run `work` with the sandbox's PATH, HOME and state folder as this process's own, for what is called and not started. */
export function withEnvOf<T>(sandbox: Sandbox, work: () => T): T {
  const names = ["PATH", "HOME", "A11Y_CHECKOUT_FOLLOW_DIR", "A11Y_FLEET_JOBS_DIR"] as const;
  const before = names.map((name) => process.env[name]);
  for (const name of names) process.env[name] = sandbox.env[name];
  try { return work(); } finally {
    names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
  }
}
