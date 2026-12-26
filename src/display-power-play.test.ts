/**
 * THE DISPLAY STAYS ON (A11-993): `ansible/display-power.yml` and `roles/worker/files/display-power.ps1`.
 *
 * The play is run whole by ansible against a fake box on this machine, with `display-awake.yml` as it ships. The stand-ins are the power module (which records the check
 * mode it was handed), the two Windows file modules, and `run-interactive.yml`, which records the command and prints what the box's display "says". The script is run
 * under `pwsh` with a stand-in for its two Windows calls.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const SCRIPT = join(ANSIBLE, "roles/worker/files/display-power.ps1");

const runs = (command: string, args: string[]) => spawnSync(command, args, { encoding: "utf8" }).status === 0;
const hasPwsh = runs("pwsh", ["-NoProfile", "-Command", "1"]);
const hasAnsible = runs("ansible-playbook", ["--version"]);

const POWER_STUB = `from ansible.module_utils.basic import AnsibleModule
import os

def main():
    m = AnsibleModule(argument_spec=dict(monitor_timeout_ac=dict(type='int', default=0)), supports_check_mode=True)
    home = os.environ['HOME']
    stored = os.path.join(home, 'timeout')
    before = int(open(stored).read())
    wanted = m.params['monitor_timeout_ac']
    with open(os.path.join(home, 'module.log'), 'a') as log:
        log.write('check=%s wanted=%d\\n' % (m.check_mode, wanted))
    if not m.check_mode and not os.path.exists(os.path.join(home, 'stuck')):
        open(stored, 'w').write(str(wanted))
    m.exit_json(changed=before != wanted, before={'monitor-timeout-ac': before})

main()
`;

const FILE_STUB = `from ansible.module_utils.basic import AnsibleModule

def main():
    m = AnsibleModule(argument_spec=dict(path=dict(type='str'), state=dict(type='str'), src=dict(type='str'), dest=dict(type='str')))
    m.exit_json(changed=False)

main()
`;

const RUN_INTERACTIVE_STUB = `- ansible.builtin.copy:
    dest: "{{ lookup('ansible.builtin.env', 'HOME') }}/command"
    content: "{{ interactive_command }}"
- ansible.builtin.set_fact:
    interactive_result:
      stdout: "{{ fake_says }}"
# As the real one: an exit code that is neither 0 nor listed as success ends the box here.
- ansible.builtin.assert:
    that: fake_exit | int in [0] + (interactive_success_codes | default([]))
    fail_msg: "a11y-display-power exited {{ fake_exit }}"
`;

interface Box { busy?: boolean; timeout?: number; stuck?: boolean; says?: string; exit?: number }

/** Runs the play against one fake box, and reports what it did there. */
async function play({ busy = false, timeout = 5, stuck = false, says = "display: session=on console=on", exit = 0 }: Box, ...args: string[]) {
  const root = mkdtempSync(join(tmpdir(), "display-power-"));
  const worker = createServer((_request, response) => response.setHeader("content-type", "application/json").end(JSON.stringify({ busy })));
  await new Promise<void>((ready) => worker.listen(0, "127.0.0.1", ready));
  try {
    const playDir = join(root, "ansible");
    const collections = join(root, "collections/ansible_collections");
    const power = join(collections, "a11y/worker/plugins/modules");
    const windows = join(collections, "ansible/windows/plugins/modules");
    for (const dir of [join(playDir, "tasks"), join(playDir, "roles/worker/tasks"), power, windows]) mkdirSync(dir, { recursive: true });
    for (const file of ["display-power.yml", "tasks/require-inventory-group.yml", "roles/worker/tasks/display-awake.yml"]) copyFileSync(join(ANSIBLE, file), join(playDir, file));
    writeFileSync(join(playDir, "tasks/run-interactive.yml"), RUN_INTERACTIVE_STUB);
    writeFileSync(join(power, "a11y_power_timeouts.py"), POWER_STUB);
    for (const name of ["win_file", "win_copy"]) writeFileSync(join(windows, `${name}.py`), FILE_STUB);
    const port = (worker.address() as AddressInfo).port;
    writeFileSync(join(playDir, "hosts.ini"), `[a11y_workers]\nbox-a ansible_connection=local ansible_host=127.0.0.1 a11y_port=${port}\n`);
    writeFileSync(join(root, "timeout"), String(timeout));
    if (stuck) writeFileSync(join(root, "stuck"), "");

    const result = await new Promise<{ status: number; output: string }>((done) => {
      execFile("ansible-playbook", ["-i", "hosts.ini", "display-power.yml", "-e", JSON.stringify({ fake_says: says, fake_exit: exit, ansible_become: false }), ...args], {
        cwd: playDir, encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: root, ANSIBLE_NOCOLOR: "1", ANSIBLE_LOCALHOST_WARNING: "False", ANSIBLE_BECOME_ALLOW_SAME_USER: "False",
          ANSIBLE_COLLECTIONS_PATH: join(root, "collections") },
      }, (error, stdout, stderr) => done({ status: error ? Number(error.code) || 1 : 0, output: `${stdout}${stderr}` }));
    });
    const read = (name: string) => existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : "";
    return { ...result, module: read("module.log").trim().split("\n"), command: read("command"), timeout: Number(read("timeout")) };
  } finally {
    worker.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const APPLY = ["-e", "a11y_display_apply=true"];
const onAnsible = { skip: hasAnsible ? false : "ansible-playbook is needed to run the play here. Not run, and not counted as a pass." };
const onPwsh = { skip: hasPwsh ? false : "pwsh is needed to run the script here. Not run, and not counted as a pass." };

test("without --apply the module runs in check mode, the script gets no -Wake, and a display that is off is only reported", onAnsible, async () => {
  const read = await play({ says: "display: session=off console=off" });
  assert.equal(read.status, 0, read.output);
  assert.deepEqual(read.module, ["check=True wanted=0", "check=True wanted=0"]);
  assert.equal(read.command, "& 'C:\\ProgramData\\a11y-witness\\display-power.ps1'");
  assert.equal(read.timeout, 5);
  assert.match(read.output, /box-a: monitor-timeout-ac was 5 min, is 5 min now; the display is off/);
});

test("with --apply the timeout is set to never, the script gets -Wake, and both are read back", onAnsible, async () => {
  const applied = await play({}, ...APPLY);
  assert.equal(applied.status, 0, applied.output);
  assert.deepEqual(applied.module, ["check=False wanted=0", "check=True wanted=0"]);
  assert.equal(applied.command, "& 'C:\\ProgramData\\a11y-witness\\display-power.ps1' -Wake");
  assert.equal(applied.timeout, 0);
  assert.match(applied.output, /box-a: monitor-timeout-ac was 5 min, is 0 min now; the display is on/);
});

test("another timeout is given as display_timeout_ac", onAnsible, async () => {
  const applied = await play({ timeout: 0 }, ...APPLY, "-e", "display_timeout_ac=5");
  assert.equal(applied.status, 0, applied.output);
  assert.equal(applied.timeout, 5);
});

test("an apply fails a box whose display is off, dimmed or unreadable after the wake, and one whose timeout did not move", onAnsible, async () => {
  for (const state of ["off", "dimmed", "unreadable"]) {
    // The script exits 1 for each, and it is the play's own line that says which state.
    const failed = await play({ says: `display: session=${state} console=on`, exit: 1 }, ...APPLY);
    assert.notEqual(failed.status, 0, state);
    assert.match(failed.output, new RegExp(`the display is ${state} \\(wanted on\\)`), state);
  }
  const silent = await play({ says: "the transcript holds no state line" }, ...APPLY);
  assert.notEqual(silent.status, 0);
  assert.match(silent.output, /the display is unreadable \(wanted on\)/);
  const stuck = await play({ stuck: true }, ...APPLY);
  assert.notEqual(stuck.status, 0);
  assert.match(stuck.output, /monitor-timeout-ac reads 5 min \(wanted\s+0\)/);
});

test("a read fails a box whose display state is unreadable", onAnsible, async () => {
  const failed = await play({ says: "display: session=unreadable console=unreadable", exit: 1 });
  assert.notEqual(failed.status, 0);
  assert.match(failed.output, /the display is unreadable\./);
});

test("--check changes nothing and runs nothing on the box, with and without the apply that provisioning passes", onAnsible, async () => {
  for (const args of [[...APPLY, "--check"], ["--check"]]) {
    const checked = await play({}, ...args);
    assert.equal(checked.status, 0, checked.output);
    assert.deepEqual(checked.module, ["check=True wanted=0", "check=True wanted=0"], args.join(" "));
    assert.equal(checked.command, "", args.join(" "));
    assert.equal(checked.timeout, 5, args.join(" "));
  }
});

test("a box that is mid-capture is refused, and nothing on it is read or set", onAnsible, async () => {
  const refused = await play({ busy: true }, ...APPLY);
  assert.notEqual(refused.status, 0);
  assert.match(refused.output, /Refuse a worker that is mid-capture/);
  assert.deepEqual(refused.module, [""]);
  assert.equal(refused.command, "");
});

test("provisioning leaves a new box with its display on, by the same tasks", () => {
  const bespoke = readFileSync(join(ANSIBLE, "roles/worker/tasks/bespoke.yml"), "utf8");
  assert.match(bespoke, /include_tasks: display-awake\.yml\n\s+vars:\n\s+display_apply: true/);
});

/** Windows' two calls, stood in: each read takes the next of `A11Y_TEST_READS`, the last one repeating. */
const FAKE_DISPLAY = `Add-Type -TypeDefinition @'
namespace A11y {
  public static class DisplayPower {
    static int next;
    public static int Read(System.Guid setting, int timeoutMs) {
      string[] reads = System.Environment.GetEnvironmentVariable("A11Y_TEST_READS").Split(',');
      return int.Parse(reads[System.Math.Min(next++, reads.Length - 1)]);
    }
    public static void Nudge() { System.Console.WriteLine("nudged"); }
  }
}
'@
`;

function script(reads: string, { wake = false, standIn = true } = {}) {
  const command = `${standIn ? FAKE_DISPLAY : ""}& '${SCRIPT}'${wake ? " -Wake" : ""}; exit $LASTEXITCODE`;
  const ran = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", env: { ...process.env, A11Y_TEST_READS: reads } });
  return { status: ran.status, output: `${ran.stdout}${ran.stderr}` };
}

test("a read names the state, sends no input, and passes for off, on and dimmed", onPwsh, () => {
  for (const [value, name] of [["0", "off"], ["1", "on"], ["2", "dimmed"]]) {
    const read = script(value!);
    assert.equal(read.status, 0, read.output);
    assert.match(read.output, new RegExp(`display: session=${name} console=${name}`), name);
    assert.doesNotMatch(read.output, /nudged/, "a read cannot wake what it is looking at");
  }
});

test("no answer and a value Windows does not define are unreadable, never on, and fail", onPwsh, () => {
  for (const value of ["-1", "7"]) {
    const read = script(value);
    assert.equal(read.status, 1, read.output);
    assert.match(read.output, /display: session=unreadable/, value);
  }
});

test("-Wake sends input, waits for the display to come on, and reports the state after it", onPwsh, () => {
  // Before the input, then once still off, then on.
  const woken = script("0,0,1", { wake: true });
  assert.equal(woken.status, 0, woken.output);
  assert.match(woken.output, /display before the wake: off\s+nudged\s+display: session=on console=on/);
});

test("-Wake fails a display that stays off or dimmed", onPwsh, () => {
  for (const [value, name] of [["0", "off"], ["2", "dimmed"]]) {
    const stayed = script(value!, { wake: true });
    assert.equal(stayed.status, 1, stayed.output);
    assert.match(stayed.output, new RegExp(`display: session=${name}`), name);
  }
});

test("the script's own C# compiles, and where Windows' calls are missing the state is unreadable", { skip: onPwsh.skip || (process.platform === "win32" && "run on a box") }, () => {
  const read = script("", { standIn: false });
  assert.equal(read.status, 1, read.output);
  // A compile error stops the script at `Add-Type`; a failed `Read` means the type was built and Windows' library was what was missing.
  assert.match(read.output, /display read failed: Exception calling "Read"/);
  assert.match(read.output, /display: session=unreadable console=unreadable/);
});
