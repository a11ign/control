/**
 * OUR NVDA GOES ON NAMED BOXES, WHOLE AND HASH-CHECKED, AND COMES OFF AGAIN (A11-814, step 7).
 *
 * `ansible/own-nvda.yml` is run whole by ansible against two fake boxes on this machine. The only edits are the pinned hashes (a fake build's) and the two Windows
 * modules, which are stand-ins of the same names: `win_powershell` runs the task's own script under `pwsh`, and `win_copy` copies. The PowerShell that decides,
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
import json, subprocess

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

interface FixtureOptions { busy?: boolean }

/** Two boxes in the inventory, a controller folder holding a fake build, and the play beside its pin. */
async function fixture({ busy = false }: FixtureOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "own-nvda-"));
  const worker = createServer((_request, response) => response.setHeader("content-type", "application/json").end(JSON.stringify({ busy })));
  await new Promise<void>((ready) => worker.listen(0, "127.0.0.1", ready));
  const play = join(root, "ansible");
  const fetched = join(root, "fetched");
  const profile = join(root, "profile");
  const modules = join(root, "collections/ansible_collections/ansible/windows/plugins/modules");
  for (const dir of [join(play, "tasks"), join(play, "files"), fetched, profile, modules]) mkdirSync(dir, { recursive: true });
  copyFileSync(join(ANSIBLE, "own-nvda.yml"), join(play, "own-nvda.yml"));
  for (const tasks of ["require-inventory-group.yml", "end-own-nvda.yml", "restart-worker.yml"]) copyFileSync(join(ANSIBLE, "tasks", tasks), join(play, "tasks", tasks));
  writeFileSync(join(modules, "win_powershell.py"), WIN_POWERSHELL_STUB);
  writeFileSync(join(modules, "win_copy.py"), WIN_COPY_STUB);
  writeFileSync(join(modules, "win_shell.py"), WIN_SHELL_STUB);
  const port = (worker.address() as AddressInfo).port;
  const box = `ansible_connection=local ansible_host=127.0.0.1 a11y_port=${port} a11y_health_url=http://127.0.0.1:${port}/health a11y_task_name=a11ysrv`;
  writeFileSync(join(play, "hosts.ini"), `[a11y_workers]\nbox-a ${box}\nbox-b ${box}\n[a11y_control]\nplane ansible_connection=local\n`);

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
  return { run, installed, profile, fetched, build, pin, workerStarts, damageCopies, exitsBeforeStop, stillToExit, close };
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
  for (const name of ["own-nvda", "own-nvda-state", "own-nvda.files.sha256"]) assert.equal(existsSync(join(home, name)), false, name);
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
