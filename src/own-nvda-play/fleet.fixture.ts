/**
 * The fake fleet `ansible/own-nvda.yml` runs against, for the tests in this folder (A11-814, step 7; split over files by A11-1085, one for each share of
 * the running time). The play is run whole by ansible against fake boxes on this machine. The only edits are the pinned hashes (a fake build's), for a test
 * whose file stays held the play's own waits (`shortenWaits`), and the Windows modules, which are stand-ins of the same names: `win_powershell` runs the task's
 * own script under `pwsh`, `win_copy` copies and `win_reboot` notes the call. The PowerShell that decides, unpacks, verifies and removes is therefore the
 * play's own.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { askedOf, layRelease, RELEASE } from "../fake-own-nvda-release.ts";
import { WIN_POWERSHELL_STUB } from "../fake-windows-modules.ts";

export const ANSIBLE = resolve(import.meta.dirname, "../../ansible");

export const PIN = JSON.parse(readFileSync(join(ANSIBLE, "files/own-nvda.json"), "utf8"));

/**
 * PowerShell writes events of its own to the journal as errors and warnings, which Grafana then shows as the host's (A11-1067). Gives `home` the settings and
 * returns the environment under which a `pwsh` writes none. Both are needed: the policy stops the script block it thinks suspicious being written down (`Add-Type`
 * is one), and the variable stops the debugger pipe whose listener fails as `pwsh` exits. `pwsh` reads `LogLevel` from `$PSHOME`'s config only, so the one here
 * changes nothing. `XDG_CONFIG_HOME` is set because `pwsh` takes its user's config from there before `HOME`, and GitHub's runner sets it.
 */
export function quietPowershell(home: string) {
  const configHome = join(home, ".config");
  const config = join(configHome, "powershell");
  mkdirSync(config, { recursive: true });
  const policies = { ScriptBlockLogging: { EnableScriptBlockLogging: false }, ModuleLogging: { EnableModuleLogging: false } };
  writeFileSync(join(config, "powershell.config.json"), JSON.stringify({ LogLevel: "Critical", PowerShellPolicies: policies }));
  return { HOME: home, XDG_CONFIG_HOME: configHome, POWERSHELL_DIAGNOSTICS_OPTOUT: "1" };
}

export const probeHome = mkdtempSync(join(tmpdir(), "own-nvda-probe-"));

export const probeEnv = { ...process.env, ...quietPowershell(probeHome) };

export const runs = (command: string, args: string[]) => spawnSync(command, args, { encoding: "utf8", env: probeEnv }).status === 0;

export const playable = runs("ansible-playbook", ["--version"]) && runs("pwsh", ["-NoProfile", "-Command", "1"]);
rmSync(probeHome, { recursive: true, force: true });

export const SKIP = "ansible-playbook and pwsh are both needed to run the play here, and one is not on PATH. Not run, and not counted as a pass.";

export const WIN_COPY_STUB = `from ansible.module_utils.basic import AnsibleModule
import filecmp, os, shutil

def main():
    m = AnsibleModule(argument_spec=dict(src=dict(type='path'), dest=dict(type='path')))
    src, dest = m.params['src'], m.params['dest']
    same = os.path.exists(dest) and filecmp.cmp(src, dest, shallow=False)
    if not same:
        shutil.copyfile(src, dest)
        if dest.endswith('.zip') and os.path.exists(os.path.join(os.environ['HOME'], 'damage-the-copy')):
            with open(dest, 'ab') as damaged:
                damaged.write(b'x')
    m.exit_json(changed=not same)

main()
`;

/** The worker task's stop and start (\`tasks/restart-worker.yml\`), written down where the test can read it. */
export const WIN_SHELL_STUB = `from ansible.module_utils.basic import AnsibleModule
import os

def main():
    m = AnsibleModule(argument_spec=dict(_raw_params=dict(type='str')))
    with open(os.path.join(os.environ['HOME'], 'win_shell.log'), 'a') as log:
        log.write(m.params['_raw_params'].strip().splitlines()[0] + chr(10))
    m.exit_json(changed=True, stdout='stopped')

main()
`;

/** A reboot, written down, which ends the holder the test named for the box being rebooted, whichever box the play takes first. It takes a moment, so two at once would be seen to overlap. */
export const WIN_REBOOT_STUB = `from ansible.module_utils.basic import AnsibleModule
import os, signal, time

def main():
    m = AnsibleModule(argument_spec=dict(reboot_timeout=dict(type='int'), post_reboot_delay=dict(type='int')))
    home = os.environ['HOME']
    started = time.time()
    # The box is known by its own profile (LOCALAPPDATA).
    named = os.path.join(os.environ['LOCALAPPDATA'], 'reboot-ends')
    if os.path.exists(named):
        with open(named) as holder:
            os.kill(int(holder.read()), signal.SIGKILL)
        os.remove(named)
    time.sleep(1)
    with open(os.path.join(home, 'win_reboot.log'), 'a') as log:
        log.write('%f %f %d %d%s' % (started, time.time(), m.params['reboot_timeout'], m.params['post_reboot_delay'], chr(10)))
    m.exit_json(changed=True)

main()
`;

export const sha256Of = (text: string) => createHash("sha256").update(text).digest("hex");

export const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

export const ADDON_FILE = "userConfig/addons/nvdaSpeechStream/globalPlugins/stream.py";

export const ADDON_MANIFEST = "userConfig/addons/nvdaSpeechStream/manifest.ini";

export const BUILD = { "nvda.exe": "the fake nvda\n", [ADDON_FILE]: "the add-on\n", [ADDON_MANIFEST]: "name = stream\n", "userConfig/nvda.ini": "[speech]\n", "library.zip": "modules\n" };

/** A fake build as the workflow leaves it: the archive and `sha256sum`'s list of what is in it. */
export function fakeBuild(into: string, files: Record<string, string>) {
  const tree = mkdtempSync(join(into, "tree-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(tree, name)), { recursive: true });
    writeFileSync(join(tree, name), text);
  }
  const archive = join(into, PIN.archive);
  rmSync(archive, { force: true });
  const zipped = spawnSync("python3", ["-I", "-c",
    "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as z:\n    for n in sys.argv[2:]:\n        z.write(n, n)", archive, ...Object.keys(files)],
  { cwd: tree, encoding: "utf8" });
  assert.equal(zipped.status, 0, zipped.stderr);
  const list = join(into, PIN.fileList);
  writeFileSync(list, Object.keys(files).map((name) => `${sha256(join(tree, name))}  ${name}\n`).join(""));
  return { archive, list };
}

export const checkoutOf = (root: string, name: string) => join(root, `repo-${name}`);

/** The worker release on each box, and the pin an operator names. */
export function releaseOnBox(root: string, play: string) {
  /** Lays a worker release on a box, whose checker answers `answer` (`null`: the release has none). */
  const release = (name: string, answer: object | null) => layRelease(checkoutOf(root, name), answer);
  const asked = (name: string) => askedOf(checkoutOf(root, name));
  /** `-e` on `own_nvda_pin`: the file's content with `changes`. */
  const namedPin = (changes: object) => {
    const file = join(root, "named-pin.json");
    writeFileSync(file, JSON.stringify({ own_nvda_pin: { ...JSON.parse(readFileSync(join(play, "files/own-nvda.json"), "utf8")), ...changes } }));
    return ["-e", `@${file}`];
  };
  return { release, asked, namedPin };
}

export interface FixtureOptions {
  busy?: boolean;
  boxes?: number;
  /** For a test whose held file is never let go while a look for it runs: the play's copy then waits on no real clock for it (A11-1085). */
  staysHeld?: boolean;
}

/** The waits of the play that only a real box needs, each with what the test's copy says instead. */
export const WAITS = [
  { file: "own-nvda-held-files.yml", from: "[DateTime]::UtcNow.AddSeconds(10)", to: "[DateTime]::UtcNow.AddSeconds(1)" },
  { file: "own-nvda-reboot.yml", from: "  delay: 10\n", to: "  delay: 0\n" },
];

/** A play that no longer says what is to be replaced fails the test, rather than waiting its real time again unseen. */
export function shortenWaits(tasks: string) {
  for (const { file, from, to } of WAITS) {
    const text = readFileSync(join(tasks, file), "utf8");
    assert.ok(text.includes(from), `${file} no longer says \`${from.trim()}\`, which a test shortens`);
    writeFileSync(join(tasks, file), text.replace(from, to));
  }
}

export interface Health { status?: number; busy?: boolean }

function layModules(into: string) {
  const stubs = { win_powershell: WIN_POWERSHELL_STUB, win_copy: WIN_COPY_STUB, win_shell: WIN_SHELL_STUB, win_reboot: WIN_REBOOT_STUB };
  for (const [name, stub] of Object.entries(stubs)) writeFileSync(join(into, `${name}.py`), stub);
}

/** The most boxes the fake inventory holds, in its order. */
export const BOX_NAMES = ["a", "b", "c"];

type Ran = Promise<{ status: number; output: string }>;

/** Runs one step of another play, as that play's file words it. As a role's, it runs from the role's own folder, where a relative include is looked for first. */
const stepRunner = (play: string, playbook: (file: string, args: string[]) => Ran) => (step: object, { ofRole = false } = {}, ...args: string[]): Ran => {
  const common = { hosts: "a11y_workers", gather_facts: false, any_errors_fatal: true };
  if (ofRole) {
    mkdirSync(join(play, "roles/worker/tasks"), { recursive: true });
    writeFileSync(join(play, "roles/worker/tasks/main.yml"), JSON.stringify([step]));
  }
  writeFileSync(join(play, "step.yml"), JSON.stringify([ofRole ? { ...common, roles: ["worker"] } : { ...common, tasks: [step] }]));
  return playbook("step.yml", args);
};

/** Two boxes in the inventory (or `boxes`), a controller folder holding a fake build, and the play beside its pin. */
export async function fixture({ busy = false, boxes = 2, staysHeld = false }: FixtureOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "own-nvda-"));
  const quiet = quietPowershell(root);
  // What `/health` answers, one entry a request; when they run out it answers as the fixture was made.
  const answers: Health[] = [];
  const askedAt: number[] = [];
  const worker = createServer((_request, response) => {
    askedAt.push(Date.now() / 1000);
    const answer = answers.shift() ?? { busy };
    response.statusCode = answer.status ?? 200;
    response.setHeader("content-type", "application/json").end(JSON.stringify({ busy: answer.busy ?? busy }));
  });
  await new Promise<void>((ready) => worker.listen(0, "127.0.0.1", ready));
  const play = join(root, "ansible");
  const fetched = join(root, "fetched");
  const profile = join(root, "profile");
  const modules = join(root, "collections/ansible_collections/ansible/windows/plugins/modules");
  for (const dir of [join(play, "tasks"), join(play, "vars"), join(play, "files"), fetched, profile, modules]) mkdirSync(dir, { recursive: true });
  for (const file of ["own-nvda.yml", "vars/own-nvda.yml"]) copyFileSync(join(ANSIBLE, file), join(play, file));
  for (const tasks of ["install-own-nvda.yml", "own-nvda-where.yml", "ask-own-nvda.yml", "require-inventory-group.yml", "end-own-nvda.yml", "own-nvda-held-files.yml", "own-nvda-reboot.yml", "restart-worker.yml"]) copyFileSync(join(ANSIBLE, "tasks", tasks), join(play, "tasks", tasks));
  if (staysHeld) shortenWaits(join(play, "tasks"));
  layModules(modules);
  const port = (worker.address() as AddressInfo).port;
  const box = `ansible_connection=local ansible_host=127.0.0.1 a11y_port=${port} a11y_health_url=http://127.0.0.1:${port}/health a11y_task_name=a11ysrv`;
  // Every box but the first has its own profile, given by the interpreter its modules run under.
  const profileOf = (name: string) => (name === "a" ? profile : join(root, `profile-${name}`));
  const onBox = (name: string) => {
    const own = `${box} a11y_repo_path=${checkoutOf(root, name)}`;
    if (name === "a") return own;
    const interpreter = join(root, `python-${name}`);
    writeFileSync(interpreter, `#!/bin/sh\nLOCALAPPDATA='${profileOf(name)}' exec python3 "$@"\n`);
    chmodSync(interpreter, 0o755);
    return `${own} ansible_python_interpreter=${interpreter}`;
  };
  writeFileSync(join(play, "hosts.ini"), `[a11y_workers]\n${BOX_NAMES.slice(0, boxes).map((name) => `box-${name} ${onBox(name)}\n`).join("")}[a11y_control]\nplane ansible_connection=local\n`);

  const build = fakeBuild(fetched, BUILD);
  const pin = () => writeFileSync(join(play, "files/own-nvda.json"),
    JSON.stringify({ ...PIN, archiveSha256: sha256(build.archive), fileListSha256: sha256(build.list) }));
  pin();

  const playbook = (file: string, args: string[]): Ran => new Promise((done) => {
    execFile("ansible-playbook", ["-i", "hosts.ini", file, "-e", `own_nvda_archive_dir=${fetched}`, ...args], {
      cwd: play, encoding: "utf8",
      env: { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`, ...quiet, LOCALAPPDATA: profile, ANSIBLE_NOCOLOR: "1", ANSIBLE_LOCALHOST_WARNING: "False",
        ANSIBLE_COLLECTIONS_PATH: join(root, "collections"),
        ANSIBLE_HOME: join(root, ".ansible"), ANSIBLE_REMOTE_TMP: join(root, ".ansible/tmp") },
    }, (error, stdout, stderr) => done({ status: error ? Number(error.code) || 1 : 0, output: `${stdout}${stderr}` }));
  });
  const run = (...args: string[]) => playbook("own-nvda.yml", args);
  const runStep = stepRunner(play, playbook);
  const installed = join(profile, "a11ign/own-nvda");
  const close = () => {
    worker.close();
    rmSync(root, { recursive: true, force: true });
  };
  const workerStarts = () => (existsSync(join(root, "win_shell.log")) ? readFileSync(join(root, "win_shell.log"), "utf8").split("Start-ScheduledTask").length - 1 : 0);
  const damageCopies = () => writeFileSync(join(root, "damage-the-copy"), "");
  const named = join(root, "exit-before-stop");
  const exitsBeforeStop = (pid: number) => writeFileSync(named, String(pid));
  const stillToExit = () => existsSync(named);
  const reboots = () => {
    const log = join(root, "win_reboot.log");
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8").trim().split("\n").map((line) => line.split(" ").map(Number));
  };
  /** The reboot of the first box ends the first PID, of the second box the second. */
  const rebootEnds = (...pids: number[]) => pids.forEach((pid, box) => writeFileSync(join(profileOf(BOX_NAMES[box]), "reboot-ends"), String(pid)));
  const letsGoSoon = (pid: number) => writeFileSync(join(root, "let-go-soon"), String(pid));
  const failTheLook = () => writeFileSync(join(root, "fail-the-look"), "");
  const healthAnswers = (...next: Health[]) => answers.push(...next);
  const installedOn = (name: string) => join(profileOf(name), "a11ign/own-nvda");
  return { run, runStep, installed, installedOn, profile, fetched, build, pin, workerStarts, damageCopies, exitsBeforeStop, stillToExit,
    reboots, rebootEnds, letsGoSoon, failTheLook, healthAnswers, askedAt, close, ...releaseOnBox(root, play) };
}

/** The output with its folded lines joined, so that a message reads as one line. */
export const said = (output: string) => output.replace(/\\\n\s*/g, "").replace(/\s+/g, " ");

export const ONE_BOX = ["--limit", "box-a"];

export type Fixture = Awaited<ReturnType<typeof fixture>>;

/** A play that has to work before the test can begin, failing with what it said. */
export async function mustRun(fleet: Pick<Fixture, "run">, ...args: string[]) {
  const play = await fleet.run(...args);
  assert.equal(play.status, 0, play.output);
}

/** A test of the play against a fresh fixture, taken down however it ends. */
export function playTest(name: string, check: (fleet: Fixture) => Promise<void>, options: FixtureOptions = {}) {
  test(name, async (t) => {
    if (!playable) return t.skip(SKIP);
    const fleet = await fixture(options);
    try {
      await check(fleet);
    } finally {
      fleet.close();
    }
  });
}

/** A process the test started, listened to from its start so that its `exit` cannot be missed. */
export function listened<Child extends ChildProcess>(child: Child) {
  const exited = once(child, "exit");
  // A spawn that fails rejects this before anything awaits it; whoever does await it still sees the rejection.
  exited.catch(() => {});
  return Object.assign(child, { exited });
}

/** How long a process the play should have ended is waited for. */
export const END_GUARD_MS = 30_000;

/**
 * The signal that ended `child`, once Node has seen it end: `signalCode` read at once is null for a process that ended a moment ago. The guard is a last
 * resort, since rstest's own test timeout is off here and a process that never ends would hang the run; reaching it fails with the play's `output`.
 */
export async function endedBy(child: ReturnType<typeof listened>, output: string, guardMs = END_GUARD_MS) {
  let guard: NodeJS.Timeout | undefined;
  const never = new Promise<never>((_resolve, reject) => {
    guard = globalThis.setTimeout(() => reject(new Error(`PID ${child.pid} has not ended after ${guardMs} ms. The play said:\n${output}`)), guardMs);
  });
  try {
    const [, signal] = await Promise.race([child.exited, never]);
    return signal as NodeJS.Signals | null;
  } finally {
    clearTimeout(guard);
  }
}

/** A process whose executable is inside the install, as an NVDA the worker kept would be. */
export async function runFromInstall(installed: string, name = "running") {
  // Node's own binary: `sleep` is one program for every coreutils name on some hosts, and a copy under another name exits at once.
  const executable = join(installed, name);
  copyFileSync(process.execPath, executable);
  chmodSync(executable, 0o755);
  const running = listened(spawn(executable, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }));
  await once(running, "spawn");
  return running;
}

export const idleNode = () => listened(spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }));

/** What the journal holds for `match`, or nothing where there is no journal to read. */
export const journal = (...match: string[]) => spawnSync("journalctl", [...match, "-o", "cat", "-q", "--no-pager", "--since", "-5min"], { encoding: "utf8" }).stdout ?? "";

/** Waits until the journal holds a line written now, so that what was written before it is there too. False where it cannot be read. */
export async function journalCaughtUp() {
  const mark = `own-nvda-${process.pid}-${Date.now()}`;
  spawnSync("logger", ["-t", "own-nvda-test", mark]);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (journal("-t", "own-nvda-test").includes(mark)) return true;
    await setTimeout(100);
  }
  return false;
}

/** A process that holds a file of the install open and locked without running from it, as one that loaded our DLL does. */
export async function holdFile(path: string, { listedAsModule = true } = {}) {
  // .NET on Linux takes an exclusive lock for `FileShare.None`, so this shared one stops that open and not a read, as a loaded DLL does on Windows. It
  // lists a mapped file as a module of the process.
  const program = [
    "import fcntl, mmap, sys, time",
    "held = open(sys.argv[1], 'rb')",
    "fcntl.flock(held, fcntl.LOCK_SH)",
    "mapped = mmap.mmap(held.fileno(), 0, prot=mmap.PROT_READ | mmap.PROT_EXEC, flags=mmap.MAP_PRIVATE) if sys.argv[2:] else None",
    "print('held', flush=True)",
    "time.sleep(300)",
  ].join("\n");
  const holder = listened(spawn("python3", ["-I", "-c", program, path, ...(listedAsModule ? ["mapped"] : [])], { stdio: ["ignore", "pipe", "inherit"] }));
  const ended = holder.exited.then(() => Promise.reject(new Error(`the holder of ${path} ended before it held it`)));
  await Promise.race([once(holder.stdout, "data"), ended]);
  return holder;
}

/** The files the installed build holds, each with what is in it. */
export const installedFiles = (installed: string) => Object.fromEntries(Object.keys(BUILD).map((name) => [name, readFileSync(join(installed, name), "utf8")]));

/** The play run against an install one of whose files is held, with the holder gone however it ends. */
export async function withHeldFile(fleet: Fixture, check: (holder: Awaited<ReturnType<typeof holdFile>>) => Promise<void>) {
  const holder = await holdFile(join(fleet.installed, "library.zip"));
  try {
    await check(holder);
  } finally {
    holder.kill("SIGKILL");
  }
}

export const ABSENT = ["-e", "own_nvda_state=absent"];

export const TWO_BOXES = ["--limit", "box-a,box-b"];

/** Both of two boxes installed, each with our NVDA running from it and another process holding one of its files. */
export async function withTwoHeldBoxes(fleet: Fixture, check: (holders: number[], running: Awaited<ReturnType<typeof runFromInstall>>[]) => Promise<void>) {
  await mustRun(fleet, ...TWO_BOXES);
  const boxes = ["a", "b"].map(fleet.installedOn);
  const running = await Promise.all(boxes.map((box) => runFromInstall(box)));
  const holders = await Promise.all(boxes.map((box) => holdFile(join(box, "library.zip"))));
  try {
    await check(holders.map((holder) => holder.pid as number), running);
  } finally {
    for (const process of [...holders, ...running]) process.kill("SIGKILL");
  }
}

export const BOTH_NAMES = new RegExp(`box-b: the build to install is run 51221135139 \\(commit 3611bdd2\\), and worker release ${RELEASE} there needs run 51856297007 \\(commit 51651825\\)`);
