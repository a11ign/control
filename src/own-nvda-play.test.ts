/**
 * OUR NVDA GOES ON NAMED BOXES, WHOLE AND HASH-CHECKED, AND COMES OFF AGAIN (A11-814, step 7).
 *
 * `ansible/own-nvda.yml` is run whole by ansible against fake boxes on this machine. The only edits are the pinned hashes (a fake build's) and the Windows
 * modules, which are stand-ins of the same names: `win_powershell` runs the task's own script under `pwsh`, `win_copy` copies and `win_reboot` notes the call. The PowerShell that decides,
 * unpacks, verifies and removes is therefore the play's own.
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
import { askedOf, layRelease, OLDER_BUILD, RELEASE, RIGHT_BUILD } from "./fake-own-nvda-release.ts";
import { WIN_POWERSHELL_STUB } from "./fake-windows-modules.ts";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const PIN = JSON.parse(readFileSync(join(ANSIBLE, "files/own-nvda.json"), "utf8"));

/**
 * PowerShell writes events of its own to the journal as errors and warnings, which Grafana then shows as the host's (A11-1067). Gives `home` the settings and
 * returns the environment under which a `pwsh` writes none. Both are needed: the policy stops the script block it thinks suspicious being written down (`Add-Type`
 * is one), and the variable stops the debugger pipe whose listener fails as `pwsh` exits. `pwsh` reads `LogLevel` from `$PSHOME`'s config only, so the one here
 * changes nothing. `XDG_CONFIG_HOME` is set because `pwsh` takes its user's config from there before `HOME`, and GitHub's runner sets it.
 */
function quietPowershell(home: string) {
  const configHome = join(home, ".config");
  const config = join(configHome, "powershell");
  mkdirSync(config, { recursive: true });
  const policies = { ScriptBlockLogging: { EnableScriptBlockLogging: false }, ModuleLogging: { EnableModuleLogging: false } };
  writeFileSync(join(config, "powershell.config.json"), JSON.stringify({ LogLevel: "Critical", PowerShellPolicies: policies }));
  return { HOME: home, XDG_CONFIG_HOME: configHome, POWERSHELL_DIAGNOSTICS_OPTOUT: "1" };
}

const probeHome = mkdtempSync(join(tmpdir(), "own-nvda-probe-"));
const probeEnv = { ...process.env, ...quietPowershell(probeHome) };
const runs = (command: string, args: string[]) => spawnSync(command, args, { encoding: "utf8", env: probeEnv }).status === 0;
const playable = runs("ansible-playbook", ["--version"]) && runs("pwsh", ["-NoProfile", "-Command", "1"]);
rmSync(probeHome, { recursive: true, force: true });
const SKIP = "ansible-playbook and pwsh are both needed to run the play here, and one is not on PATH. Not run, and not counted as a pass.";

const WIN_COPY_STUB = `from ansible.module_utils.basic import AnsibleModule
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
const WIN_SHELL_STUB = `from ansible.module_utils.basic import AnsibleModule
import os

def main():
    m = AnsibleModule(argument_spec=dict(_raw_params=dict(type='str')))
    with open(os.path.join(os.environ['HOME'], 'win_shell.log'), 'a') as log:
        log.write(m.params['_raw_params'].strip().splitlines()[0] + chr(10))
    m.exit_json(changed=True, stdout='stopped')

main()
`;

/** A reboot, written down, which ends the holder the test named. It takes a moment, so two at once would be seen to overlap. */
const WIN_REBOOT_STUB = `from ansible.module_utils.basic import AnsibleModule
import os, signal, time

def main():
    m = AnsibleModule(argument_spec=dict(reboot_timeout=dict(type='int'), post_reboot_delay=dict(type='int')))
    home = os.environ['HOME']
    started = time.time()
    # One holder a reboot: the first still named.
    named = os.path.join(home, 'reboot-ends')
    if os.path.exists(named):
        with open(named) as holders:
            pids = holders.read().split()
        if pids:
            os.kill(int(pids[0]), signal.SIGKILL)
        with open(named, 'w') as holders:
            holders.write(' '.join(pids[1:]))
    time.sleep(1)
    with open(os.path.join(home, 'win_reboot.log'), 'a') as log:
        log.write('%f %f %d %d%s' % (started, time.time(), m.params['reboot_timeout'], m.params['post_reboot_delay'], chr(10)))
    m.exit_json(changed=True)

main()
`;

const sha256Of = (text: string) => createHash("sha256").update(text).digest("hex");
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

const ADDON_FILE = "userConfig/addons/nvdaSpeechStream/globalPlugins/stream.py";
const ADDON_MANIFEST = "userConfig/addons/nvdaSpeechStream/manifest.ini";
const BUILD = { "nvda.exe": "the fake nvda\n", [ADDON_FILE]: "the add-on\n", [ADDON_MANIFEST]: "name = stream\n", "userConfig/nvda.ini": "[speech]\n", "library.zip": "modules\n" };

/** A fake build as the workflow leaves it: the archive and `sha256sum`'s list of what is in it. */
function fakeBuild(into: string, files: Record<string, string>) {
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

const checkoutOf = (root: string, name: string) => join(root, `repo-${name}`);

/** The worker release on each box, and the pin an operator names. */
function releaseOnBox(root: string, play: string) {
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

interface FixtureOptions { busy?: boolean; boxes?: number }

interface Health { status?: number; busy?: boolean }

/** Two boxes in the inventory (or `boxes`), a controller folder holding a fake build, and the play beside its pin. */
async function fixture({ busy = false, boxes = 2 }: FixtureOptions = {}) {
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
  for (const dir of [join(play, "tasks"), join(play, "files"), fetched, profile, modules]) mkdirSync(dir, { recursive: true });
  copyFileSync(join(ANSIBLE, "own-nvda.yml"), join(play, "own-nvda.yml"));
  for (const tasks of ["ask-own-nvda.yml", "require-inventory-group.yml", "end-own-nvda.yml", "own-nvda-held-files.yml", "own-nvda-reboot.yml", "restart-worker.yml"]) copyFileSync(join(ANSIBLE, "tasks", tasks), join(play, "tasks", tasks));
  writeFileSync(join(modules, "win_powershell.py"), WIN_POWERSHELL_STUB);
  writeFileSync(join(modules, "win_copy.py"), WIN_COPY_STUB);
  writeFileSync(join(modules, "win_shell.py"), WIN_SHELL_STUB);
  writeFileSync(join(modules, "win_reboot.py"), WIN_REBOOT_STUB);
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
  writeFileSync(join(play, "hosts.ini"), `[a11y_workers]\n${["a", "b", "c"].slice(0, boxes).map((name) => `box-${name} ${onBox(name)}\n`).join("")}[a11y_control]\nplane ansible_connection=local\n`);

  const build = fakeBuild(fetched, BUILD);
  const pin = () => writeFileSync(join(play, "files/own-nvda.json"),
    JSON.stringify({ ...PIN, archiveSha256: sha256(build.archive), fileListSha256: sha256(build.list) }));
  pin();

  const run = (...args: string[]) => new Promise<{ status: number; output: string }>((done) => {
    execFile("ansible-playbook", ["-i", "hosts.ini", "own-nvda.yml", "-e", `own_nvda_archive_dir=${fetched}`, ...args], {
      cwd: play, encoding: "utf8",
      env: { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`, ...quiet, LOCALAPPDATA: profile, ANSIBLE_NOCOLOR: "1", ANSIBLE_LOCALHOST_WARNING: "False",
        ANSIBLE_COLLECTIONS_PATH: join(root, "collections"),
        ANSIBLE_HOME: join(root, ".ansible"), ANSIBLE_REMOTE_TMP: join(root, ".ansible/tmp") },
    }, (error, stdout, stderr) => done({ status: error ? Number(error.code) || 1 : 0, output: `${stdout}${stderr}` }));
  });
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
  const rebootEnds = (...pids: number[]) => writeFileSync(join(root, "reboot-ends"), pids.join(" "));
  const letsGoSoon = (pid: number) => writeFileSync(join(root, "let-go-soon"), String(pid));
  const failTheLook = () => writeFileSync(join(root, "fail-the-look"), "");
  const healthAnswers = (...next: Health[]) => answers.push(...next);
  const installedOn = (name: string) => join(profileOf(name), "a11ign/own-nvda");
  return { run, installed, installedOn, profile, fetched, build, pin, workerStarts, damageCopies, exitsBeforeStop, stillToExit,
    reboots, rebootEnds, letsGoSoon, failTheLook, healthAnswers, askedAt, close, ...releaseOnBox(root, play) };
}

/** The output with its folded lines joined, so that a message reads as one line. */
const said = (output: string) => output.replace(/\\\n\s*/g, "").replace(/\s+/g, " ");

const ONE_BOX = ["--limit", "box-a"];
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** A play that has to work before the test can begin, failing with what it said. */
async function mustRun(fleet: Pick<Fixture, "run">, ...args: string[]) {
  const play = await fleet.run(...args);
  assert.equal(play.status, 0, play.output);
}

/** A test of the play against a fresh fixture, taken down however it ends. */
function playTest(name: string, check: (fleet: Fixture) => Promise<void>, options: FixtureOptions = {}) {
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

test("the pin names one run's artifact and both hashes", () => {
  assert.match(PIN.archiveSha256, /^[0-9a-f]{64}$/);
  assert.match(PIN.fileListSha256, /^[0-9a-f]{64}$/);
  assert.match(PIN.commit, /^[0-9a-f]{40}$/);
  assert.ok(Number.isInteger(PIN.runId));
  assert.equal(PIN.repository, "a11ign/nvda-speech-stream");
});

playTest("the whole fleet and a host that is no worker are refused, and nothing is installed", async (fleet) => {
  for (const args of [[], ["--limit", "a11y_workers"], ["--limit", "box-a,box-b"], ["--limit", "plane"], ["--limit", "box-a,plane"], [...ONE_BOX, "-e", "own_nvda_state=gone"]]) {
    const refused = await fleet.run(...args);
    assert.notEqual(refused.status, 0, `${JSON.stringify(args)}\n${refused.output}`);
    assert.match(refused.output, /needs `--limit=<some workers, not all>`/, `${JSON.stringify(args)}\n${refused.output}`);
    assert.equal(existsSync(fleet.installed), false, `${JSON.stringify(args)}\n${refused.output}`);
  }
});

playTest("a box that is mid-capture is refused", async (fleet) => {
  const refused = await fleet.run(...ONE_BOX);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /Refuse a worker that is mid-capture/, refused.output);
  assert.equal(existsSync(fleet.installed), false, refused.output);
}, { busy: true });

playTest("an archive or file list that is missing or not the pinned one is refused, with the command that fetches it", async (fleet) => {
  for (const file of [fleet.build.archive, fleet.build.list]) {
    const pinned = readFileSync(file);
    writeFileSync(file, "another build");
    const changed = await fleet.run(...ONE_BOX);
    assert.notEqual(changed.status, 0, `${file}\n${changed.output}`);
    assert.match(changed.output, new RegExp(`gh run download ${PIN.runId} --repo ${PIN.repository}`), `${file}\n${changed.output}`);
    rmSync(file);
    const absent = await fleet.run(...ONE_BOX);
    assert.notEqual(absent.status, 0, `${file} absent\n${absent.output}`);
    assert.match(absent.output, /does not hold the pinned build/, `${file} absent\n${absent.output}`);
    assert.equal(existsSync(fleet.profile + "/a11ign"), false, `nothing was written to the box\n${absent.output}`);
    writeFileSync(file, pinned);
  }
});

playTest("it installs the build whole, changes nothing the second time, repairs a damaged install, and removes all of it", async (fleet) => {
  const home = join(fleet.profile, "a11ign");

  const first = await fleet.run(...ONE_BOX);
  assert.equal(first.status, 0, first.output);
  for (const [name, text] of Object.entries(BUILD)) assert.equal(readFileSync(join(fleet.installed, name), "utf8"), text, `${name}\n${first.output}`);
  assert.equal(existsSync(join(home, "own-nvda.zip")), false, `the archive is not left on the box\n${first.output}`);

  const again = await fleet.run(...ONE_BOX);
  assert.equal(again.status, 0, again.output);
  assert.match(again.output, /box-a +: ok=\d+ +changed=0 /, again.output);
  assert.match(again.output, /and already was/, again.output);

  writeFileSync(join(fleet.installed, "library.zip"), "gutted");
  writeFileSync(join(fleet.installed, "stray.log"), "not ours");
  rmSync(join(fleet.installed, "nvda.exe"));
  const repaired = await fleet.run(...ONE_BOX);
  assert.equal(repaired.status, 0, repaired.output);
  assert.equal(readFileSync(join(fleet.installed, "library.zip"), "utf8"), BUILD["library.zip"], repaired.output);
  assert.equal(existsSync(join(fleet.installed, "nvda.exe")), true, repaired.output);
  assert.equal(existsSync(join(fleet.installed, "stray.log")), false, repaired.output);

  mkdirSync(join(home, "own-nvda-state"));
  const removed = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
  assert.equal(removed.status, 0, removed.output);
  for (const name of ["own-nvda", "own-nvda.held-probe", "own-nvda-state", "own-nvda.files.sha256"]) assert.equal(existsSync(join(home, name)), false, `${name}\n${removed.output}`);
  const gone = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
  assert.match(gone.output, /box-a +: ok=\d+ +changed=0 /, gone.output);
});

playTest("an archive that arrives on the box changed is never unpacked", async (fleet) => {
  fleet.damageCopies();
  const refused = await fleet.run(...ONE_BOX);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /the archive on this box has sha256 [0-9A-F]{64}, not [0-9a-f]{64}; nothing was unpacked/, refused.output);
  assert.equal(existsSync(fleet.installed), false, refused.output);
});

playTest("an archive that does not hold what the file list says never takes the place of the install", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const list = readFileSync(fleet.build.list, "utf8");
  fakeBuild(fleet.fetched, { ...BUILD, "library.zip": "other modules\n" });
  writeFileSync(fleet.build.list, list);
  writeFileSync(join(fleet.installed, "nvda.exe"), "damaged, so that the play unpacks again");
  fleet.pin();
  const refused = await fleet.run(...ONE_BOX);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /the unpacked archive is not the build: changed: library\.zip/, refused.output);
  assert.equal(readFileSync(join(fleet.installed, "library.zip"), "utf8"), BUILD["library.zip"], refused.output);
});

/** A process the test started, listened to from its start so that its `exit` cannot be missed. */
function listened<Child extends ChildProcess>(child: Child) {
  const exited = once(child, "exit");
  // A spawn that fails rejects this before anything awaits it; whoever does await it still sees the rejection.
  exited.catch(() => {});
  return Object.assign(child, { exited });
}

/** How long a process the play should have ended is waited for. */
const END_GUARD_MS = 30_000;

/**
 * The signal that ended `child`, once Node has seen it end: `signalCode` read at once is null for a process that ended a moment ago. The guard is a last
 * resort, since rstest's own test timeout is off here and a process that never ends would hang the run; reaching it fails with the play's `output`.
 */
async function endedBy(child: ReturnType<typeof listened>, output: string, guardMs = END_GUARD_MS) {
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
async function runFromInstall(installed: string, name = "running") {
  // Node's own binary: `sleep` is one program for every coreutils name on some hosts, and a copy under another name exits at once.
  const executable = join(installed, name);
  copyFileSync(process.execPath, executable);
  chmodSync(executable, 0o755);
  const running = listened(spawn(executable, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }));
  await once(running, "spawn");
  return running;
}

const idleNode = () => listened(spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }));

/** What the journal holds for `match`, or nothing where there is no journal to read. */
const journal = (...match: string[]) => spawnSync("journalctl", [...match, "-o", "cat", "-q", "--no-pager", "--since", "-5min"], { encoding: "utf8" }).stdout ?? "";

/** Waits until the journal holds a line written now, so that what was written before it is there too. False where it cannot be read. */
async function journalCaughtUp() {
  const mark = `own-nvda-${process.pid}-${Date.now()}`;
  spawnSync("logger", ["-t", "own-nvda-test", mark]);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (journal("-t", "own-nvda-test").includes(mark)) return true;
    await setTimeout(100);
  }
  return false;
}

test("the PowerShell of a play writes no errors or warnings of its own to the journal", async (t) => {
  if (!playable) return t.skip(SKIP);
  const home = mkdtempSync(join(tmpdir(), "own-nvda-quiet-"));
  try {
    // As on GitHub's runner, which points `pwsh` at its own user's config.
    const runners = { ...process.env, XDG_CONFIG_HOME: join(home, "the-runners-own") };
    const shell = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.IO.Compression.FileSystem; $PID"],
      { encoding: "utf8", env: { ...runners, ...quietPowershell(home) } });
    assert.equal(shell.status, 0, shell.stderr);
    if (!(await journalCaughtUp())) return t.skip("there is no journal to read here");
    const pid = `_PID=${shell.stdout.trim()}`;
    assert.equal(journal(pid, "-p", "warning"), "");
    assert.doesNotMatch(journal(pid), /ScriptBlock_Compile|NamedPipeIPC/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a process that was only just ended is waited for", async () => {
  const ended = idleNode();
  ended.kill("SIGKILL");
  assert.equal(ended.signalCode, null, "Node has not seen the exit yet, so reading it at once says nothing");
  assert.equal(await endedBy(ended, "the play's output"), "SIGKILL");
});

test("a process that never ends fails with what the play said", async () => {
  const staying = idleNode();
  try {
    await assert.rejects(endedBy(staying, "the play's output", 1), /has not ended after 1 ms\. The play said:\nthe play's output/);
  } finally {
    staying.kill("SIGKILL");
  }
});

test("a setup play that fails says why", async () => {
  await assert.rejects(mustRun({ run: async () => ({ status: 1, output: "why the play stopped" }) }), /why the play stopped/);
});

test("a holder that ends before it holds its file says so", { timeout: 30_000 }, async () => {
  await assert.rejects(holdFile(join(tmpdir(), "own-nvda-no-such-file")), /ended before it held it/);
});

playTest("an NVDA the idle worker still runs from our folder is ended, and the worker restarted, before the files move", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  assert.equal(fleet.workerStarts(), 0, "nothing was running, so the worker was left alone");
  const cases = [{ args: [], staysInstalled: true }, { args: ["-e", "own_nvda_state=absent"], staysInstalled: false }];
  for (const [index, { args, staysInstalled }] of cases.entries()) {
    const running = await runFromInstall(fleet.installed);
    try {
      const result = await fleet.run(...ONE_BOX, ...args);
      assert.equal(result.status, 0, result.output);
      assert.equal(await endedBy(running, result.output), "SIGKILL", `the play ended it\n${result.output}`);
      assert.equal(fleet.workerStarts(), index + 1, `the worker was restarted once\n${result.output}`);
      assert.equal(existsSync(join(fleet.installed, "nvda.exe")), staysInstalled, result.output);
    } finally {
      running.kill();
    }
  }
});

playTest("a process that exits after it was listed does not fail the removal", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const staying = await runFromInstall(fleet.installed);
  const leaving = await runFromInstall(fleet.installed, "leaving");
  try {
    fleet.exitsBeforeStop(leaving.pid as number);
    const result = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
    assert.equal(result.status, 0, result.output);
    assert.equal(fleet.stillToExit(), false, `the named process was ended between the listing and the stop\n${result.output}`);
    assert.equal(await endedBy(staying, result.output), "SIGKILL", `the other process was ended\n${result.output}`);
    assert.equal(fleet.workerStarts(), 1, `the worker was restarted once\n${result.output}`);
    assert.equal(existsSync(fleet.installed), false, result.output);
  } finally {
    staying.kill();
    leaving.kill();
  }
});

/** A process that holds a file of the install open and locked without running from it, as one that loaded our DLL does. */
async function holdFile(path: string, { listedAsModule = true } = {}) {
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
const installedFiles = (installed: string) => Object.fromEntries(Object.keys(BUILD).map((name) => [name, readFileSync(join(installed, name), "utf8")]));

/** The play run against an install one of whose files is held, with the holder gone however it ends. */
async function withHeldFile(fleet: Fixture, check: (holder: Awaited<ReturnType<typeof holdFile>>) => Promise<void>) {
  const holder = await holdFile(join(fleet.installed, "library.zip"));
  try {
    await check(holder);
  } finally {
    holder.kill("SIGKILL");
  }
}

const ABSENT = ["-e", "own_nvda_state=absent"];

playTest("a file held by a process that does not run from the install is freed with one reboot, and everything is removed", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  assert.equal(fleet.reboots().length, 0, "nothing held, no reboot");
  await withHeldFile(fleet, async (holder) => {
    fleet.rebootEnds(holder.pid as number);
    // The first check of the play, the second before the reboot, then a worker that is not serving yet.
    fleet.healthAnswers({}, {}, { status: 503 });
    const before = fleet.askedAt.length;
    const removed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.equal(removed.status, 0, removed.output);
    assert.equal(fleet.reboots().length, 1, removed.output);
    assert.deepEqual(fleet.reboots()[0].slice(2), [600, 15], `verify-code.yml's timings\n${removed.output}`);
    assert.equal(fleet.askedAt.length - before, 4, `it asked until /health answered 200\n${removed.output}`);
    assert.match(removed.output, new RegExp(`1 path\\(s\\) of \\S+ are held: \\S+library\\.zip \\(held by python[\\d.]* \\(PID ${holder.pid}\\)\\)\\.`), removed.output);
    assert.equal(fleet.workerStarts(), 0, `the reboot replaces the restart\n${removed.output}`);
    assert.equal(existsSync(fleet.installed), false, removed.output);
  });
});

playTest("a damaged install with a held file is replaced after a reboot, which replaces the restart of the worker", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  writeFileSync(join(fleet.installed, "nvda.exe"), "damaged");
  const running = await runFromInstall(fleet.installed);
  try {
    await withHeldFile(fleet, async (holder) => {
      fleet.rebootEnds(holder.pid as number);
      const repaired = await fleet.run(...ONE_BOX);
      assert.equal(repaired.status, 0, repaired.output);
      assert.equal(await endedBy(running, repaired.output), "SIGKILL", `ours was ended\n${repaired.output}`);
      assert.equal(fleet.reboots().length, 1, repaired.output);
      assert.equal(fleet.workerStarts(), 0, `the reboot replaces the restart\n${repaired.output}`);
      assert.deepEqual(installedFiles(fleet.installed), BUILD, repaired.output);
    });
  } finally {
    running.kill();
  }
});

playTest("a file still held after the reboot fails the play, names the file, and deletes nothing", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const running = await runFromInstall(fleet.installed);
  await withHeldFile(fleet, async () => {
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    assert.match(failed.output, /still held after a reboot: \S+library\.zip \(held by python.*Nothing was deleted/, failed.output);
    assert.equal(fleet.reboots().length, 1, failed.output);
    assert.equal(await endedBy(running, failed.output), "SIGKILL", failed.output);
    assert.equal(fleet.workerStarts(), 0, `the reboot restarted the worker\n${failed.output}`);
    assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
  }).finally(() => running.kill());
});

playTest("a holder that shows no module of the install is said to be unidentified, and changes nothing else", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const holder = await holdFile(join(fleet.installed, "library.zip"), { listedAsModule: false });
  try {
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    assert.match(failed.output, /1 path\(s\) are still held after a reboot: \S+library\.zip \(holder not identified\)\. Nothing was deleted/, failed.output);
    assert.equal(fleet.reboots().length, 1, failed.output);
    assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
  } finally {
    holder.kill("SIGKILL");
  }
});

playTest("a folder that cannot be moved while no file is held is freed with a reboot, and failed if it stays so", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  // Windows refuses to rename a folder a process works in; Linux does not, so the folder above is closed to renames instead.
  const above = dirname(fleet.installed);
  chmodSync(above, 0o555);
  try {
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    assert.match(failed.output, /1 path\(s\) are still held after a reboot: \S+own-nvda \(holder not identified\)\. Nothing was deleted/, failed.output);
    assert.equal(fleet.reboots().length, 1, failed.output);
    assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
  } finally {
    chmodSync(above, 0o755);
  }
});

playTest("a failure names every held file, past the five the log lists, each with its own holder", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const unseen = ["extra-1", "extra-2", "extra-3", "extra-4", "extra-5"];
  for (const name of unseen) writeFileSync(join(fleet.installed, name), name);
  const holders = [await holdFile(join(fleet.installed, "library.zip"))];
  try {
    for (const name of unseen) holders.push(await holdFile(join(fleet.installed, name), { listedAsModule: false }));
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    const [, named] = /6 path\(s\) are still held after a reboot: (.*)\. Nothing was deleted/.exec(failed.output) ?? [];
    assert.match(named, new RegExp(`library\\.zip \\(held by python[\\d.]* \\(PID ${holders[0].pid}\\)\\)`), failed.output);
    for (const name of unseen) assert.ok(named.includes(`${name} (holder not identified)`), `${name}\n${failed.output}`);
    const [, logged] = /6 path\(s\) of \S+ are held: (.*)/.exec(failed.output) ?? [];
    assert.equal(logged.match(/\((held by|holder not identified)/g)?.length, 5, failed.output);
  } finally {
    for (const holder of holders) holder.kill("SIGKILL");
  }
});

playTest("a worker that became busy after the first check, or that does not answer, is not rebooted", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  await withHeldFile(fleet, async () => {
    for (const second of [{ busy: true }, { status: 500 }]) {
      fleet.healthAnswers({}, second);
      const refused = await fleet.run(...ONE_BOX, ...ABSENT);
      assert.notEqual(refused.status, 0, `${JSON.stringify(second)}\n${refused.output}`);
      assert.match(refused.output, /box-a is busy, or does not answer \/health\. It was not rebooted, and nothing was deleted/, refused.output);
      assert.equal(fleet.reboots().length, 0, `${JSON.stringify(second)}\n${refused.output}`);
      assert.equal(fleet.workerStarts(), 0, `nothing of ours was ended, so there is no worker to restart\n${refused.output}`);
      assert.deepEqual(installedFiles(fleet.installed), BUILD, refused.output);
    }
  });
});

const TWO_BOXES = ["--limit", "box-a,box-b"];

/** Both of two boxes installed, each with our NVDA running from it and another process holding one of its files. */
async function withTwoHeldBoxes(fleet: Fixture, check: (holders: number[], running: Awaited<ReturnType<typeof runFromInstall>>[]) => Promise<void>) {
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

playTest("two boxes that hold a file are rebooted one at a time, each asked whether it is busy right before its own reboot", async (fleet) => {
  await withTwoHeldBoxes(fleet, async (holders) => {
    fleet.rebootEnds(...holders);
    const before = fleet.askedAt.length;
    const removed = await fleet.run(...TWO_BOXES, ...ABSENT);
    assert.equal(removed.status, 0, removed.output);
    const [first, second, ...more] = fleet.reboots();
    assert.deepEqual(more, [], removed.output);
    assert.ok(second[0] >= first[1], `the second reboot began at ${second[0]}, before the first ended at ${first[1]}\n${removed.output}`);
    // Two first checks, then for each box in turn one before its reboot and one after.
    const asked = fleet.askedAt.slice(before);
    assert.equal(asked.length, 6, removed.output);
    assert.ok(asked[4] >= first[1], `the second box was asked after the first had rebooted\n${removed.output}`);
    for (const name of ["a", "b"]) assert.equal(existsSync(fleet.installedOn(name)), false, `${name}\n${removed.output}`);
  });
}, { boxes: 3 });

playTest("a box that fails before its reboot stops the others, and every worker whose NVDA was ended is restarted", async (fleet) => {
  await withTwoHeldBoxes(fleet, async (_holders, running) => {
    fleet.healthAnswers({}, {}, { busy: true });
    const failed = await fleet.run(...TWO_BOXES, ...ABSENT);
    // The reason first: a play that stopped earlier also fails, and ends nothing.
    assert.match(said(failed.output), /box-a is busy, or does not answer \/health\. It was not rebooted, and nothing was deleted/, failed.output);
    assert.notEqual(failed.status, 0, failed.output);
    assert.deepEqual(await Promise.all(running.map((nvda) => endedBy(nvda, failed.output))), ["SIGKILL", "SIGKILL"], failed.output);
    assert.equal(fleet.reboots().length, 0, failed.output);
    assert.equal(fleet.workerStarts(), 2, failed.output);
  });
}, { boxes: 3 });

playTest("a box with nothing held, already restarted, is not restarted again when another box fails", async (fleet) => {
  await mustRun(fleet, ...TWO_BOXES);
  const running = await Promise.all(["a", "b"].map((name) => runFromInstall(fleet.installedOn(name))));
  try {
    await withHeldFile(fleet, async () => {
      // Two first checks, the wait after box-b's restart, then box-a's check before its reboot.
      fleet.healthAnswers({}, {}, {}, { busy: true });
      const failed = await fleet.run(...TWO_BOXES, ...ABSENT);
      assert.match(failed.output, /box-a is busy, or does not answer/, failed.output);
      // box-b once, when it was found free, and box-a once, after its refusal.
      assert.equal(fleet.workerStarts(), 2, failed.output);
    });
  } finally {
    for (const nvda of running) nvda.kill();
  }
}, { boxes: 3 });

playTest("a worker that is still busy after the refusal is not restarted either", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const running = await runFromInstall(fleet.installed);
  try {
    await withHeldFile(fleet, async () => {
      fleet.healthAnswers({}, { busy: true }, { busy: true });
      const refused = await fleet.run(...ONE_BOX, ...ABSENT);
      assert.match(said(refused.output), /box-a is busy, or does not answer \/health\. It was not rebooted, and nothing was deleted/, refused.output);
      assert.notEqual(refused.status, 0, refused.output);
      assert.equal(await endedBy(running, refused.output), "SIGKILL", refused.output);
      assert.equal(fleet.workerStarts(), 0, refused.output);
    });
  } finally {
    running.kill();
  }
});

playTest("a file that is let go within the wait needs no reboot", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  await withHeldFile(fleet, async (holder) => {
    fleet.letsGoSoon(holder.pid as number);
    const removed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.equal(removed.status, 0, removed.output);
    assert.equal(await endedBy(holder, removed.output), "SIGTERM", `it was held when the play looked\n${removed.output}`);
    assert.equal(fleet.reboots().length, 0, removed.output);
    assert.equal(existsSync(fleet.installed), false, removed.output);
  });
});

playTest("a read-only file is not taken for a held one", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  chmodSync(join(fleet.installed, "library.zip"), 0o444);
  const removed = await fleet.run(...ONE_BOX, ...ABSENT);
  assert.equal(removed.status, 0, removed.output);
  assert.equal(fleet.reboots().length, 0, removed.output);
  assert.equal(existsSync(fleet.installed), false, removed.output);
});

playTest("a look for held files that fails deletes nothing, and the worker whose NVDA was ended is restarted", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const running = await runFromInstall(fleet.installed);
  try {
    fleet.failTheLook();
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    assert.match(failed.output, /the look for held files failed/, failed.output);
    assert.equal(await endedBy(running, failed.output), "SIGKILL", failed.output);
    assert.equal(fleet.workerStarts(), 1, failed.output);
    assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
  } finally {
    running.kill();
  }
});

playTest("a file that may not be opened at all counts as held", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  chmodSync(join(fleet.installed, "library.zip"), 0o000);
  const failed = await fleet.run(...ONE_BOX, ...ABSENT);
  chmodSync(join(fleet.installed, "library.zip"), 0o644);
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /still held after a reboot: \S+library\.zip \(holder not identified\)\./, failed.output);
  assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
});

const BOTH_NAMES = new RegExp(`box-b: the build to install is run 51221135139 \\(commit 3611bdd2\\), and worker release ${RELEASE} there needs run 51856297007 \\(commit 51651825\\)`);

playTest("a build the worker on a box would refuse is refused with both names, and nothing is written to any box", async (fleet) => {
  fleet.release("a", RIGHT_BUILD);
  fleet.release("b", OLDER_BUILD);
  const refused = await fleet.run(...TWO_BOXES);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(said(refused.output), BOTH_NAMES, refused.output);
  assert.match(refused.output, /Nothing was changed/, refused.output);
  for (const name of ["a", "b"]) assert.equal(existsSync(join(fleet.installedOn(name), "..")), false, `box-${name}\n${refused.output}`);
  const [asked] = fleet.asked("b");
  assert.deepEqual(asked!.args, ["--list"], refused.output);
  const lines = ([ADDON_FILE, ADDON_MANIFEST] as const).map((name) => `${sha256Of(BUILD[name]!)}  ${name}`);
  assert.deepEqual(asked!.stdin!.trim().split(/\r?\n/), lines, `the add-on lines of the list, one a line, and no others\n${refused.output}`);
}, { boxes: 3 });

playTest("the same older build named by the override is installed, with a warning naming both", async (fleet) => {
  fleet.release("a", RIGHT_BUILD);
  fleet.release("b", OLDER_BUILD);
  const unchanged = await fleet.run(...TWO_BOXES, ...fleet.namedPin({}));
  assert.notEqual(unchanged.status, 0, `a pin equal to the file is not the override\n${unchanged.output}`);
  assert.match(said(unchanged.output), BOTH_NAMES, unchanged.output);
  assert.equal(existsSync(fleet.installedOn("b")), false, unchanged.output);
  const named = await fleet.run(...TWO_BOXES, ...fleet.namedPin({ runId: 1 }));
  assert.equal(named.status, 0, named.output);
  assert.match(said(named.output), new RegExp(`WARNING: ${BOTH_NAMES.source}\\. It is installed because -e own_nvda_pin names it`), named.output);
  assert.doesNotMatch(said(named.output), /WARNING: box-a/, named.output);
  for (const name of ["a", "b"]) assert.equal(existsSync(join(fleet.installedOn(name), "nvda.exe")), true, `${name}\n${named.output}`);
}, { boxes: 3 });

playTest("a release with no checker installs as before, with a warning; one the release takes installs without", async (fleet) => {
  fleet.release("a", null);
  const unchecked = await fleet.run(...ONE_BOX);
  assert.equal(unchecked.status, 0, unchecked.output);
  assert.match(said(unchecked.output), new RegExp(`WARNING: box-a: worker release ${RELEASE} does not say which build of our NVDA it needs`), unchecked.output);
  fleet.release("a", RIGHT_BUILD);
  const taken = await fleet.run(...ONE_BOX);
  assert.equal(taken.status, 0, taken.output);
  assert.doesNotMatch(taken.output, /WARNING: box-a/, taken.output);
});

playTest("a checker that cannot answer stops the install, and taking ours off never asks it", async (fleet) => {
  fleet.release("a", { cannot: "the list names no file of the add-on" });
  const stopped = await fleet.run(...ONE_BOX);
  assert.notEqual(stopped.status, 0, stopped.output);
  assert.match(said(stopped.output), /gave no answer \(exit 1\):.*the list names no file of the add-on/, stopped.output);
  assert.equal(existsSync(join(fleet.installed, "..")), false, stopped.output);
  const before = fleet.asked("a").length;
  const removed = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
  assert.equal(removed.status, 0, removed.output);
  assert.equal(fleet.asked("a").length, before, removed.output);
});
