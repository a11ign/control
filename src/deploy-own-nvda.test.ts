/**
 * A DEPLOY FAILS WHEN THE BOX'S BUILD OF OUR NVDA IS NOT ONE THE RELEASE TAKES (A11-1060).
 *
 * `ansible/tasks/verify-own-nvda.yml` and `deploy.yml`'s own `Report` task run under the real `ansible-playbook` over local boxes, each with a checkout that
 * holds a stand-in release. `win_powershell` is a stand-in that runs the task's own script under `pwsh`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { readBackBoxes } from "./deploy-read-back.ts";
import { askedOf, layRelease, NOT_INSTALLED, OLDER_BUILD, RELEASE, RIGHT_BUILD } from "./fake-own-nvda-release.ts";
import { WIN_POWERSHELL_STUB } from "./fake-windows-modules.ts";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");

const runs = (command: string, args: string[]) => spawnSync(command, args, { encoding: "utf8" }).status === 0;
const playable = runs("ansible-playbook", ["--version"]) && runs("pwsh", ["-NoProfile", "-Command", "1"]);
const SKIP = { skip: playable ? false : "ansible-playbook and pwsh are both needed to run the tasks here, and one is not on PATH. Not run, and not counted as a pass." };

type Task = Record<string, unknown> & { name: string };
type Play = { name: string; tasks: Task[]; post_tasks: Task[] };
const PLAYS = parse(readFileSync(join(ANSIBLE, "deploy.yml"), "utf8"), { merge: true }) as Play[];

const CODE = "d27e9c0806f878a2";
const SHA = "0123456789012345678901234567890123456789";

/** Runs the check and then the Report over one box per entry, dropping a box that fails, as the trial play does. */
function deployRead(boxes: Record<string, object | null>, vars: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-own-nvda-"));
  try {
    const modules = join(dir, "collections/ansible_collections/ansible/windows/plugins/modules");
    for (const made of [modules, join(dir, "tasks")]) mkdirSync(made, { recursive: true });
    writeFileSync(join(modules, "win_powershell.py"), WIN_POWERSHELL_STUB);
    for (const task of ["verify-own-nvda.yml", "ask-own-nvda.yml"]) copyFileSync(join(ANSIBLE, "tasks", task), join(dir, "tasks", task));
    const format = readFileSync(join(ANSIBLE, "ansible.cfg"), "utf8").match(/^callback_result_format = .*$/m)![0];
    writeFileSync(join(dir, "ansible.cfg"), `[defaults]\n${format}\n`);
    for (const [name, answer] of Object.entries(boxes)) layRelease(join(dir, name), answer);
    writeFileSync(join(dir, "hosts.ini"), `[boxes]\n${Object.keys(boxes).map((name) => `${name} ansible_connection=local a11y_repo_path=${join(dir, name)}\n`).join("")}`);
    writeFileSync(join(dir, "play.json"), JSON.stringify([{
      hosts: "boxes", gather_facts: false, any_errors_fatal: false,
      vars: { guest_head: { stdout: SHA }, served_code: CODE, expected_code: { stdout: CODE }, ...vars },
      tasks: [{ "ansible.builtin.import_tasks": "tasks/verify-own-nvda.yml" }],
      post_tasks: PLAYS[0]!.post_tasks,
    }]));
    const ran = spawnSync("ansible-playbook", ["-i", "hosts.ini", "play.json"], {
      cwd: dir, encoding: "utf8",
      env: { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`, HOME: dir, ANSIBLE_CONFIG: join(dir, "ansible.cfg"), ANSIBLE_NOCOLOR: "1",
        ANSIBLE_LOCALHOST_WARNING: "False", ANSIBLE_COLLECTIONS_PATH: join(dir, "collections"),
        ANSIBLE_HOME: join(dir, ".ansible"), ANSIBLE_REMOTE_TMP: join(dir, ".ansible/tmp") },
    });
    const log = `${ran.stdout}${ran.stderr}`;
    return { status: ran.status, log, said: log.replace(/\\\n\s*/g, "").replace(/\s+/g, " "), readBack: readBackBoxes(ran.stdout),
      asked: Object.keys(boxes).map((name) => askedOf(join(dir, name))) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("an older build and no build of ours fail and are not read back; the right one and a release with no checker pass", SKIP, () => {
  const run = deployRead({ older: OLDER_BUILD, right: RIGHT_BUILD, guidepup: NOT_INSTALLED, unchecked: null });
  assert.notEqual(run.status, 0, run.log);
  assert.deepEqual(run.readBack.sort(), ["right", "unchecked"], run.log);
  assert.match(run.said, new RegExp(`older: our NVDA on this box is run 51221135139 \\(commit 3611bdd2\\), and worker release ${RELEASE} needs run 51856297007 \\(commit 51651825\\)\\.`), run.log);
  assert.match(run.said, /Move the pin in `ansible\/files\/own-nvda\.json`/);
  assert.match(run.said, new RegExp(`right: worker release ${RELEASE} takes our NVDA, run 51856297007`));
  assert.match(run.said, new RegExp(`guidepup: our NVDA is not installed, and worker release ${RELEASE} captures with it\\.`));
  assert.match(run.said, new RegExp(`WARNING: unchecked: worker release ${RELEASE} does not say which build of our NVDA it needs`));
  assert.doesNotMatch(run.said, /WARNING: (right|older)/);
  // The box is asked about its own install, not about a list.
  assert.deepEqual(run.asked[0], [{ args: [], stdin: null }]);
});

test("boxes that pass leave the run a success", SKIP, () => {
  const run = deployRead({ right: RIGHT_BUILD });
  assert.equal(run.status, 0, run.log);
  assert.deepEqual(run.readBack, ["right"]);
});

test("A11-933: a box without our NVDA passes, with a warning, on a trial and where the next play puts a build on", SKIP, () => {
  const cases: Record<string, string>[] = [{ a11y_trial_version: "0.46.0" }, { own_nvda_follows: "true" }];
  for (const vars of cases) {
    const run = deployRead({ guidepup: NOT_INSTALLED }, vars);
    assert.equal(run.status, 0, run.log);
    assert.deepEqual(run.readBack, ["guidepup"]);
    assert.match(run.said, /WARNING: guidepup: our NVDA is not installed, so this box can only capture with guidepup/);
  }
});

test("A11-1134: with own_nvda_follows a build the release refuses is warned about, not failed: the next play replaces it", SKIP, () => {
  const followed = deployRead({ older: OLDER_BUILD }, { own_nvda_follows: "true" });
  assert.equal(followed.status, 0, followed.log);
  assert.deepEqual(followed.readBack, ["older"]);
  assert.match(followed.said, /WARNING: older: our NVDA on this box is run 51221135139 .* The next play replaces or removes it\./, followed.log);
  const alone = deployRead({ older: OLDER_BUILD }, { own_nvda_follows: "false" });
  assert.notEqual(alone.status, 0, alone.log);
});

test("a checker that cannot answer fails the box with its own words", SKIP, () => {
  const run = deployRead({ broken: { cannot: "the add-on folder cannot be read" } });
  assert.notEqual(run.status, 0, run.log);
  assert.deepEqual(run.readBack, []);
  assert.match(run.said, /gave no answer \(exit 1\):.*the add-on folder cannot be read/, run.log);
});

test("both plays of deploy.yml ask after the code is read back and before the Report", () => {
  assert.equal(PLAYS.length, 2);
  for (const play of PLAYS) {
    const imports = play.tasks.map((task) => task["ansible.builtin.import_tasks"]);
    const code = imports.indexOf("tasks/verify-code.yml");
    assert.ok(code >= 0, play.name);
    assert.equal(imports.indexOf("tasks/verify-own-nvda.yml"), code + 1, play.name);
    assert.deepEqual(play.post_tasks.map((task) => task.name), ["Report"], play.name);
  }
});
