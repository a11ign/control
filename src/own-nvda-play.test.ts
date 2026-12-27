/**
 * OUR NVDA GOES ON NAMED BOXES, WHOLE AND HASH-CHECKED, AND COMES OFF AGAIN (A11-814, step 7).
 *
 * `ansible/own-nvda.yml` is run whole by ansible against fake boxes on this machine. The only edits are the pinned hashes (a fake build's) and the Windows
 * modules, which are stand-ins of the same names: `win_powershell` runs the task's own script under `pwsh`, `win_copy` copies and `win_reboot` notes the call. The PowerShell that decides,
 * unpacks, verifies and removes is therefore the play's own.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const PIN = JSON.parse(readFileSync(join(ANSIBLE, "files/own-nvda.json"), "utf8"));

const runs = (command: string, args: string[]) => spawnSync(command, args, { encoding: "utf8" }).status === 0;
const playable = runs("ansible-playbook", ["--version"]) && runs("pwsh", ["-NoProfile", "-Command", "1"]);
const SKIP = "ansible-playbook and pwsh are both needed to run the play here, and one is not on PATH. Not run, and not counted as a pass.";

const WIN_POWERSHELL_STUB = `from ansible.module_utils.basic import AnsibleModule
import json, os, subprocess

WRAPPER = r'''
$ErrorActionPreference = 'Stop'
$given = [Console]::In.ReadToEnd() | ConvertFrom-Json
$Ansible = [pscustomobject]@{ Changed = $true; Failed = $false }
$params = @{}
if ($given.parameters) { foreach ($p in $given.parameters.PSObject.Properties) { $params[$p.Name] = $p.Value } }
# A helper that ends with its parent, made to happen every time: the PID the fixture named ends after the task listed it and before the task's first stop.
function Stop-Process {
  $named = Join-Path $env:HOME 'exit-before-stop'
  if (Test-Path -LiteralPath $named) {
    $leaving = [Diagnostics.Process]::GetProcessById([int](Get-Content -LiteralPath $named))
    $leaving.Kill()
    if (-not $leaving.WaitForExit(30000)) { throw "the process the test named does not end" }
    Remove-Item -LiteralPath $named
  }
  Microsoft.PowerShell.Management\\Stop-Process @args
}
$output = @(& ([scriptblock]::Create($given.script)) @params)
ConvertTo-Json -Depth 6 -Compress @{ output = $output; changed = $Ansible.Changed; failed = $Ansible.Failed }
'''

def main():
    m = AnsibleModule(argument_spec=dict(script=dict(type='str'), parameters=dict(type='dict')))
    if "'ReadWrite', 'None'" in m.params['script'] and os.path.exists(os.path.join(os.environ['HOME'], 'fail-the-look')):
        m.fail_json(msg='the look for held files failed')
    # A holder that lets go: it is ended a few seconds after the first look for held files has begun.
    letting_go = os.path.join(os.environ['HOME'], 'let-go-soon')
    if "'ReadWrite', 'None'" in m.params['script'] and os.path.exists(letting_go):
        with open(letting_go) as named:
            pid = int(named.read())
        os.remove(letting_go)
        subprocess.Popen(['sh', '-c', 'sleep 4; kill %d' % pid], start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    p = subprocess.run(['pwsh', '-NoProfile', '-NonInteractive', '-Command', WRAPPER], input=json.dumps(m.params), capture_output=True, text=True)
    if p.returncode != 0:
        m.fail_json(msg=p.stderr)
    result = json.loads(p.stdout.splitlines()[-1])
    if result.pop('failed'):
        m.fail_json(msg=str(result['output']))
    m.exit_json(**result)

main()
`;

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

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

const BUILD = { "nvda.exe": "the fake nvda\n", "userConfig/nvda.ini": "[speech]\n", "library.zip": "modules\n" };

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

interface FixtureOptions { busy?: boolean; boxes?: number }

interface Health { status?: number; busy?: boolean }

/** Two boxes in the inventory (or `boxes`), a controller folder holding a fake build, and the play beside its pin. */
async function fixture({ busy = false, boxes = 2 }: FixtureOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "own-nvda-"));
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
  for (const tasks of ["require-inventory-group.yml", "end-own-nvda.yml", "own-nvda-held-files.yml", "own-nvda-reboot.yml", "restart-worker.yml"]) copyFileSync(join(ANSIBLE, "tasks", tasks), join(play, "tasks", tasks));
  writeFileSync(join(modules, "win_powershell.py"), WIN_POWERSHELL_STUB);
  writeFileSync(join(modules, "win_copy.py"), WIN_COPY_STUB);
  writeFileSync(join(modules, "win_shell.py"), WIN_SHELL_STUB);
  writeFileSync(join(modules, "win_reboot.py"), WIN_REBOOT_STUB);
  const port = (worker.address() as AddressInfo).port;
  const box = `ansible_connection=local ansible_host=127.0.0.1 a11y_port=${port} a11y_health_url=http://127.0.0.1:${port}/health a11y_task_name=a11ysrv`;
  // Every box but the first has its own profile, given by the interpreter its modules run under.
  const profileOf = (name: string) => (name === "a" ? profile : join(root, `profile-${name}`));
  const onBox = (name: string) => {
    if (name === "a") return box;
    const interpreter = join(root, `python-${name}`);
    writeFileSync(interpreter, `#!/bin/sh\nLOCALAPPDATA='${profileOf(name)}' exec python3 "$@"\n`);
    chmodSync(interpreter, 0o755);
    return `${box} ansible_python_interpreter=${interpreter}`;
  };
  writeFileSync(join(play, "hosts.ini"), `[a11y_workers]\n${["a", "b", "c"].slice(0, boxes).map((name) => `box-${name} ${onBox(name)}\n`).join("")}[a11y_control]\nplane ansible_connection=local\n`);

  const build = fakeBuild(fetched, BUILD);
  const pin = () => writeFileSync(join(play, "files/own-nvda.json"),
    JSON.stringify({ ...PIN, archiveSha256: sha256(build.archive), fileListSha256: sha256(build.list) }));
  pin();

  const run = (...args: string[]) => new Promise<{ status: number; output: string }>((done) => {
    execFile("ansible-playbook", ["-i", "hosts.ini", "own-nvda.yml", "-e", `own_nvda_archive_dir=${fetched}`, ...args], {
      cwd: play, encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: root, LOCALAPPDATA: profile, ANSIBLE_NOCOLOR: "1", ANSIBLE_LOCALHOST_WARNING: "False",
        ANSIBLE_COLLECTIONS_PATH: join(root, "collections") },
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
    reboots, rebootEnds, letsGoSoon, failTheLook, healthAnswers, askedAt, close };
}

const ONE_BOX = ["--limit", "box-a"];
type Fixture = Awaited<ReturnType<typeof fixture>>;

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
    assert.notEqual(refused.status, 0, JSON.stringify(args));
    assert.match(refused.output, /needs `--limit=<some workers, not all>`/, JSON.stringify(args));
  }
  assert.equal(existsSync(fleet.installed), false);
});

playTest("a box that is mid-capture is refused", async (fleet) => {
  const refused = await fleet.run(...ONE_BOX);
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /Refuse a worker that is mid-capture/);
  assert.equal(existsSync(fleet.installed), false);
}, { busy: true });

playTest("an archive or file list that is missing or not the pinned one is refused, with the command that fetches it", async (fleet) => {
  for (const file of [fleet.build.archive, fleet.build.list]) {
    const pinned = readFileSync(file);
    writeFileSync(file, "another build");
    const changed = await fleet.run(...ONE_BOX);
    assert.notEqual(changed.status, 0, file);
    assert.match(changed.output, new RegExp(`gh run download ${PIN.runId} --repo ${PIN.repository}`), file);
    rmSync(file);
    assert.notEqual((await fleet.run(...ONE_BOX)).status, 0, `${file} absent`);
    writeFileSync(file, pinned);
  }
  assert.equal(existsSync(fleet.profile + "/a11ign"), false, "nothing was written to the box");
});

playTest("it installs the build whole, changes nothing the second time, repairs a damaged install, and removes all of it", async (fleet) => {
  const home = join(fleet.profile, "a11ign");

  const first = await fleet.run(...ONE_BOX);
  assert.equal(first.status, 0, first.output);
  for (const [name, text] of Object.entries(BUILD)) assert.equal(readFileSync(join(fleet.installed, name), "utf8"), text, name);
  assert.equal(existsSync(join(home, "own-nvda.zip")), false, "the archive is not left on the box");

  const again = await fleet.run(...ONE_BOX);
  assert.equal(again.status, 0, again.output);
  assert.match(again.output, /box-a +: ok=\d+ +changed=0 /);
  assert.match(again.output, /and already was/);

  writeFileSync(join(fleet.installed, "library.zip"), "gutted");
  writeFileSync(join(fleet.installed, "stray.log"), "not ours");
  rmSync(join(fleet.installed, "nvda.exe"));
  const repaired = await fleet.run(...ONE_BOX);
  assert.equal(repaired.status, 0, repaired.output);
  assert.equal(readFileSync(join(fleet.installed, "library.zip"), "utf8"), BUILD["library.zip"]);
  assert.equal(existsSync(join(fleet.installed, "nvda.exe")), true);
  assert.equal(existsSync(join(fleet.installed, "stray.log")), false);

  mkdirSync(join(home, "own-nvda-state"));
  const removed = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
  assert.equal(removed.status, 0, removed.output);
  for (const name of ["own-nvda", "own-nvda.held-probe", "own-nvda-state", "own-nvda.files.sha256"]) assert.equal(existsSync(join(home, name)), false, name);
  const gone = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
  assert.match(gone.output, /box-a +: ok=\d+ +changed=0 /);
});

playTest("an archive that arrives on the box changed is never unpacked", async (fleet) => {
  fleet.damageCopies();
  const refused = await fleet.run(...ONE_BOX);
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /the archive on this box has sha256 [0-9A-F]{64}, not [0-9a-f]{64}; nothing was unpacked/);
  assert.equal(existsSync(fleet.installed), false);
});

playTest("an archive that does not hold what the file list says never takes the place of the install", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  const list = readFileSync(fleet.build.list, "utf8");
  fakeBuild(fleet.fetched, { ...BUILD, "library.zip": "other modules\n" });
  writeFileSync(fleet.build.list, list);
  writeFileSync(join(fleet.installed, "nvda.exe"), "damaged, so that the play unpacks again");
  fleet.pin();
  const refused = await fleet.run(...ONE_BOX);
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /the unpacked archive is not the build: changed: library\.zip/);
  assert.equal(readFileSync(join(fleet.installed, "library.zip"), "utf8"), BUILD["library.zip"]);
});

/** A process whose executable is inside the install, as an NVDA the worker kept would be. */
async function runFromInstall(installed: string, name = "running") {
  // Node's own binary: `sleep` is one program for every coreutils name on some hosts, and a copy under another name exits at once.
  const executable = join(installed, name);
  copyFileSync(process.execPath, executable);
  chmodSync(executable, 0o755);
  const running = spawn(executable, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  await once(running, "spawn");
  return running;
}

playTest("an NVDA the idle worker still runs from our folder is ended, and the worker restarted, before the files move", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  assert.equal(fleet.workerStarts(), 0, "nothing was running, so the worker was left alone");
  const cases = [{ args: [], staysInstalled: true }, { args: ["-e", "own_nvda_state=absent"], staysInstalled: false }];
  for (const [index, { args, staysInstalled }] of cases.entries()) {
    const running = await runFromInstall(fleet.installed);
    try {
      const result = await fleet.run(...ONE_BOX, ...args);
      assert.equal(result.status, 0, result.output);
      assert.equal(running.signalCode, "SIGKILL", "the play ended it");
      assert.equal(fleet.workerStarts(), index + 1, "the worker was restarted once");
      assert.equal(existsSync(join(fleet.installed, "nvda.exe")), staysInstalled);
    } finally {
      running.kill();
    }
  }
});

playTest("a process that exits after it was listed does not fail the removal", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  const staying = await runFromInstall(fleet.installed);
  const leaving = await runFromInstall(fleet.installed, "leaving");
  try {
    fleet.exitsBeforeStop(leaving.pid as number);
    const result = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
    assert.equal(result.status, 0, result.output);
    assert.equal(fleet.stillToExit(), false, "the named process was ended between the listing and the stop");
    assert.equal(staying.signalCode, "SIGKILL", "the other process was ended");
    assert.equal(fleet.workerStarts(), 1, "the worker was restarted once");
    assert.equal(existsSync(fleet.installed), false);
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
  const holder = spawn("python3", ["-I", "-c", program, path, ...(listedAsModule ? ["mapped"] : [])], { stdio: ["ignore", "pipe", "inherit"] });
  await once(holder.stdout, "data");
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
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  assert.equal(fleet.reboots().length, 0, "nothing held, no reboot");
  await withHeldFile(fleet, async (holder) => {
    fleet.rebootEnds(holder.pid as number);
    // The first check of the play, the second before the reboot, then a worker that is not serving yet.
    fleet.healthAnswers({}, {}, { status: 503 });
    const before = fleet.askedAt.length;
    const removed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.equal(removed.status, 0, removed.output);
    assert.equal(fleet.reboots().length, 1);
    assert.deepEqual(fleet.reboots()[0].slice(2), [600, 15], "verify-code.yml's timings");
    assert.equal(fleet.askedAt.length - before, 4, "it asked until /health answered 200");
    assert.match(removed.output, new RegExp(`1 path\\(s\\) of \\S+ are held: \\S+library\\.zip \\(held by python[\\d.]* \\(PID ${holder.pid}\\)\\)\\.`));
    assert.equal(fleet.workerStarts(), 0, "the reboot replaces the restart");
    assert.equal(existsSync(fleet.installed), false);
  });
});

playTest("a damaged install with a held file is replaced after a reboot, which replaces the restart of the worker", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  writeFileSync(join(fleet.installed, "nvda.exe"), "damaged");
  const running = await runFromInstall(fleet.installed);
  try {
    await withHeldFile(fleet, async (holder) => {
      fleet.rebootEnds(holder.pid as number);
      const repaired = await fleet.run(...ONE_BOX);
      assert.equal(repaired.status, 0, repaired.output);
      assert.equal(running.signalCode, "SIGKILL", "ours was ended");
      assert.equal(fleet.reboots().length, 1);
      assert.equal(fleet.workerStarts(), 0, "the reboot replaces the restart");
      assert.deepEqual(installedFiles(fleet.installed), BUILD);
    });
  } finally {
    running.kill();
  }
});

playTest("a file still held after the reboot fails the play, names the file, and deletes nothing", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  const running = await runFromInstall(fleet.installed);
  await withHeldFile(fleet, async () => {
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0);
    assert.match(failed.output, /still held after a reboot: \S+library\.zip \(held by python.*Nothing was deleted/);
    assert.equal(fleet.reboots().length, 1);
    assert.equal(running.signalCode, "SIGKILL");
    assert.equal(fleet.workerStarts(), 0, "the reboot restarted the worker");
    assert.deepEqual(installedFiles(fleet.installed), BUILD);
  }).finally(() => running.kill());
});

playTest("a holder that shows no module of the install is said to be unidentified, and changes nothing else", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  const holder = await holdFile(join(fleet.installed, "library.zip"), { listedAsModule: false });
  try {
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0);
    assert.match(failed.output, /1 path\(s\) are still held after a reboot: \S+library\.zip \(holder not identified\)\. Nothing was deleted/);
    assert.equal(fleet.reboots().length, 1);
    assert.deepEqual(installedFiles(fleet.installed), BUILD);
  } finally {
    holder.kill("SIGKILL");
  }
});

playTest("a folder that cannot be moved while no file is held is freed with a reboot, and failed if it stays so", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  // Windows refuses to rename a folder a process works in; Linux does not, so the folder above is closed to renames instead.
  const above = dirname(fleet.installed);
  chmodSync(above, 0o555);
  try {
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0);
    assert.match(failed.output, /1 path\(s\) are still held after a reboot: \S+own-nvda \(holder not identified\)\. Nothing was deleted/);
    assert.equal(fleet.reboots().length, 1);
    assert.deepEqual(installedFiles(fleet.installed), BUILD);
  } finally {
    chmodSync(above, 0o755);
  }
});

playTest("a failure names every held file, past the five the log lists, each with its own holder", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  const unseen = ["extra-1", "extra-2", "extra-3", "extra-4", "extra-5"];
  for (const name of unseen) writeFileSync(join(fleet.installed, name), name);
  const holders = [await holdFile(join(fleet.installed, "library.zip"))];
  try {
    for (const name of unseen) holders.push(await holdFile(join(fleet.installed, name), { listedAsModule: false }));
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0);
    const [, named] = /6 path\(s\) are still held after a reboot: (.*)\. Nothing was deleted/.exec(failed.output) ?? [];
    assert.match(named, new RegExp(`library\\.zip \\(held by python[\\d.]* \\(PID ${holders[0].pid}\\)\\)`));
    for (const name of unseen) assert.ok(named.includes(`${name} (holder not identified)`), name);
    const [, logged] = /6 path\(s\) of \S+ are held: (.*)/.exec(failed.output) ?? [];
    assert.equal(logged.match(/\((held by|holder not identified)/g)?.length, 5);
  } finally {
    for (const holder of holders) holder.kill("SIGKILL");
  }
});

playTest("a worker that became busy after the first check, or that does not answer, is not rebooted", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  await withHeldFile(fleet, async () => {
    for (const second of [{ busy: true }, { status: 500 }]) {
      fleet.healthAnswers({}, second);
      const refused = await fleet.run(...ONE_BOX, ...ABSENT);
      assert.notEqual(refused.status, 0, JSON.stringify(second));
      assert.match(refused.output, /box-a is busy, or does not answer \/health\. It was not rebooted, and nothing was deleted/);
      assert.equal(fleet.reboots().length, 0, JSON.stringify(second));
      assert.equal(fleet.workerStarts(), 0, "nothing of ours was ended, so there is no worker to restart");
      assert.deepEqual(installedFiles(fleet.installed), BUILD);
    }
  });
});

const TWO_BOXES = ["--limit", "box-a,box-b"];

/** Both of two boxes installed, each with our NVDA running from it and another process holding one of its files. */
async function withTwoHeldBoxes(fleet: Fixture, check: (holders: number[], running: Awaited<ReturnType<typeof runFromInstall>>[]) => Promise<void>) {
  const installed = await fleet.run(...TWO_BOXES);
  assert.equal(installed.status, 0, installed.output);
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
    assert.deepEqual(more, []);
    assert.ok(second[0] >= first[1], `the second reboot began at ${second[0]}, before the first ended at ${first[1]}`);
    // Two first checks, then for each box in turn one before its reboot and one after.
    const asked = fleet.askedAt.slice(before);
    assert.equal(asked.length, 6);
    assert.ok(asked[4] >= first[1], "the second box was asked after the first had rebooted");
    for (const name of ["a", "b"]) assert.equal(existsSync(fleet.installedOn(name)), false, name);
  });
}, { boxes: 3 });

playTest("a box that fails before its reboot stops the others, and every worker whose NVDA was ended is restarted", async (fleet) => {
  await withTwoHeldBoxes(fleet, async (_holders, running) => {
    fleet.healthAnswers({}, {}, { busy: true });
    const failed = await fleet.run(...TWO_BOXES, ...ABSENT);
    assert.notEqual(failed.status, 0);
    assert.deepEqual(running.map((nvda) => nvda.signalCode), ["SIGKILL", "SIGKILL"]);
    assert.equal(fleet.reboots().length, 0);
    assert.equal(fleet.workerStarts(), 2);
  });
}, { boxes: 3 });

playTest("a box with nothing held, already restarted, is not restarted again when another box fails", async (fleet) => {
  assert.equal((await fleet.run(...TWO_BOXES)).status, 0);
  const running = await Promise.all(["a", "b"].map((name) => runFromInstall(fleet.installedOn(name))));
  try {
    await withHeldFile(fleet, async () => {
      // Two first checks, the wait after box-b's restart, then box-a's check before its reboot.
      fleet.healthAnswers({}, {}, {}, { busy: true });
      const failed = await fleet.run(...TWO_BOXES, ...ABSENT);
      assert.match(failed.output, /box-a is busy, or does not answer/);
      // box-b once, when it was found free, and box-a once, after its refusal.
      assert.equal(fleet.workerStarts(), 2);
    });
  } finally {
    for (const nvda of running) nvda.kill();
  }
}, { boxes: 3 });

playTest("a worker that is still busy after the refusal is not restarted either", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  const running = await runFromInstall(fleet.installed);
  try {
    await withHeldFile(fleet, async () => {
      fleet.healthAnswers({}, { busy: true }, { busy: true });
      assert.notEqual((await fleet.run(...ONE_BOX, ...ABSENT)).status, 0);
      assert.equal(running.signalCode, "SIGKILL");
      assert.equal(fleet.workerStarts(), 0);
    });
  } finally {
    running.kill();
  }
});

playTest("a file that is let go within the wait needs no reboot", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  await withHeldFile(fleet, async (holder) => {
    fleet.letsGoSoon(holder.pid as number);
    const removed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.equal(removed.status, 0, removed.output);
    assert.equal(holder.signalCode, "SIGTERM", "it was held when the play looked");
    assert.equal(fleet.reboots().length, 0);
    assert.equal(existsSync(fleet.installed), false);
  });
});

playTest("a read-only file is not taken for a held one", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  chmodSync(join(fleet.installed, "library.zip"), 0o444);
  const removed = await fleet.run(...ONE_BOX, ...ABSENT);
  assert.equal(removed.status, 0, removed.output);
  assert.equal(fleet.reboots().length, 0);
  assert.equal(existsSync(fleet.installed), false);
});

playTest("a look for held files that fails deletes nothing, and the worker whose NVDA was ended is restarted", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  const running = await runFromInstall(fleet.installed);
  try {
    fleet.failTheLook();
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0);
    assert.match(failed.output, /the look for held files failed/);
    assert.equal(running.signalCode, "SIGKILL");
    assert.equal(fleet.workerStarts(), 1);
    assert.deepEqual(installedFiles(fleet.installed), BUILD);
  } finally {
    running.kill();
  }
});

playTest("a file that may not be opened at all counts as held", async (fleet) => {
  assert.equal((await fleet.run(...ONE_BOX)).status, 0);
  chmodSync(join(fleet.installed, "library.zip"), 0o000);
  const failed = await fleet.run(...ONE_BOX, ...ABSENT);
  chmodSync(join(fleet.installed, "library.zip"), 0o644);
  assert.notEqual(failed.status, 0);
  assert.match(failed.output, /still held after a reboot: \S+library\.zip \(holder not identified\)\./);
  assert.deepEqual(installedFiles(fleet.installed), BUILD);
});
