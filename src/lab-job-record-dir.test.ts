// no-token: renderResult -- `run()` gets a recording poster and the one child process a stub `gh`, so `renderResult` only words a fake post and nothing reaches GitHub.
/**
 * A11-864: where a lab job's record goes is `atomaut state:path lab-jobs`'s answer, for the writer (`tasks/run-job.yml`) and for the
 * `--qualify-sha` reader (`defaultRecordDir()`), and neither has a fallback. Paths are resolved from `import.meta.url`: CI lays this
 * package both at the root and at `packages/control` of the core.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { run as labJob } from "./lab-job.ts";
import { defaultRecordDir, readRecordInDir, type AskAtomaut, type Poster } from "./qualification-run.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const text = (path: string) => readFileSync(join(ROOT, path), "utf8");

type Task = Record<string, unknown> & { name: string };
const RUN_JOB = parseYaml(text("ansible/tasks/run-job.yml")) as Task[];
const indexOfTask = (start: string) => {
  const found = RUN_JOB.findIndex((task) => task.name.startsWith(start));
  assert.notEqual(found, -1, `run-job.yml has no task "${start}"`);
  return found;
};
const ASK = indexOfTask("Ask atomaut where job records go");
const NOTE = indexOfTask("No record will be written");
const MAKE = indexOfTask("Make the directory the gate reads");
const TELL = indexOfTask("Tell the gate this job ended");
const ANSWER = "{{ lab_job_record_dir.stdout | trim }}";
const HAS_PATH = ["lab_job_record_dir is succeeded", "(lab_job_record_dir.stdout | default('') | trim) is match('/')"];

test("no source spells the old record folder", () => {
  // Built from parts, so this file does not match itself.
  const parts = "cache a11ign lab-jobs".split(" ").map((part, i) => (i === 0 ? `.${part}` : part));
  const spellings = [new RegExp(parts.join("/").replaceAll(".", "\\.")), new RegExp(parts.map((p) => `["']${p.replaceAll(".", "\\.")}["']`).join("\\s*,\\s*"))];
  const sources = ["src", "ansible"].flatMap((top) => readdirSync(join(ROOT, top), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|mjs|js|yml|yaml|j2|py|sh|ps1)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !/[\\/](collections|node_modules)[\\/]/.test(path)));
  for (const read of ["run-job.yml", "qualification-run.ts"]) assert.ok(sources.some((path) => path.endsWith(read)), `the scan did not read ${read}`);
  assert.deepEqual(sources.filter((path) => spellings.some((spelling) => spelling.test(readFileSync(path, "utf8")))), []);
});

test("run-job.yml asks atomaut before the directory is made, with the ticket's settings", () => {
  assert.deepEqual(RUN_JOB[ASK], {
    name: "Ask atomaut where job records go: {{ job_name }}",
    when: "row is defined", delegate_to: "localhost", become: false, run_once: true,
    "ansible.builtin.command": { argv: ["atomaut", "state:path", "lab-jobs"] },
    register: "lab_job_record_dir", changed_when: false, ignore_errors: true, timeout: 30,
  });
  assert.ok(ASK < MAKE && MAKE < TELL);
});

test("both tasks take the registered path, and only when it is one", () => {
  const folder = (task: Task, module: string, key: string) => (task[module] as Record<string, string>)[key];
  assert.equal(folder(RUN_JOB[MAKE], "ansible.builtin.file", "path"), ANSWER);
  assert.ok(folder(RUN_JOB[TELL], "ansible.builtin.copy", "dest").startsWith(`${ANSWER}/`));
  for (const task of [RUN_JOB[MAKE], RUN_JOB[TELL]]) assert.deepEqual(task.when, ["row is defined", ...HAS_PATH]);
});

/** Run by its full path, so the play still starts when the folder it shares with a real `atomaut` is taken off `PATH`. */
const ANSIBLE_PLAYBOOK = (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir, "ansible-playbook")).find((path) => existsSync(path));
const HAS_ANSIBLE = ANSIBLE_PLAYBOOK !== undefined;
const SKIP = HAS_ANSIBLE ? undefined : "ansible-playbook is not on PATH -- an honest skip, not a pass";

/** The four real record tasks in a scratch play, with `atomaut` (a fake one, or none) as the only one on `PATH` and a scratch `HOME`. */
function playRecordTasks({ atomaut, row = 3289 }: { atomaut?: (tmp: string) => string, row?: number | null }) {
  const tmp = mkdtempSync(join(tmpdir(), "lab-job-record-dir-"));
  try {
    const [bin, home] = ["bin", "home"].map((name) => join(tmp, name));
    for (const dir of [bin, home]) mkdirSync(dir);
    if (atomaut) writeFileSync(join(bin, "atomaut"), `#!/bin/sh\n${atomaut(tmp)}\n`, { mode: 0o755 });
    writeFileSync(join(tmp, "play.yml"), stringifyYaml([{
      hosts: "localhost", connection: "local", gather_facts: false,
      vars: {
        job_name: "gate-stability", job_outcome: "success", job_exit: 0,
        job_invocation: { stdout: "abc123\n" }, lab_commit: { stdout: "308b2de5bbd8a1f0c4e7d9b3a6f2e1d0c9b8a7f6\n" },
        ...(row === null ? {} : { row }),
      },
      tasks: [ASK, NOTE, MAKE, TELL].map((index) => RUN_JOB[index]),
    }]));
    const others = (process.env.PATH ?? "").split(delimiter).filter((dir) => !existsSync(join(dir, "atomaut")));
    const run = spawnSync(ANSIBLE_PLAYBOOK as string, ["-i", "localhost,", join(tmp, "play.yml")], {
      cwd: tmp, encoding: "utf8",
      env: {
        ...process.env, PATH: [bin, ...others].join(delimiter), HOME: home, ANSIBLE_HOME: join(tmp, "ansible-home"),
        ANSIBLE_REMOTE_TEMP: join(tmp, "remote-tmp"), ANSIBLE_REMOTE_TMP: join(tmp, "remote-tmp"),
      },
    });
    const written = readdirSync(tmp, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".json") && !path.startsWith("ansible-home"));
    const records = written.map((path) => ({ path: join(tmp, path), record: JSON.parse(readFileSync(join(tmp, path), "utf8")) as Record<string, unknown> }));
    return { status: run.status, out: `${run.stdout}\n${run.stderr}`, records, tmp, homeHolds: readdirSync(home) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("the record goes to the folder atomaut answers", { skip: SKIP }, () => {
  const { status, out, records, tmp } = playRecordTasks({ atomaut: (dir) => `[ "$*" = "state:path lab-jobs" ] && echo '${join(dir, "state", "lab-jobs")}'` });
  assert.equal(status, 0, out);
  assert.deepEqual(records.map(({ path }) => path), [join(tmp, "state", "lab-jobs", "gate-stability-abc123.json")], out);
  const { finishedAt, ...record } = records[0].record;
  assert.match(String(finishedAt), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.deepEqual(record, {
    schema: 1, job: "gate-stability", row: 3289, invocation: "abc123", outcome: "success", exit: 0,
    commit: "308b2de5bbd8", host: "localhost",
  });
  assert.doesNotMatch(out, /did not answer with a path/);
});

for (const [what, atomaut] of [
  ["an empty answer", () => "exit 0"],
  ["a failed ask that printed a path", () => "echo /nonexistent/lab-jobs; exit 3"],
  ["a relative answer", () => "echo state/lab-jobs"],
  ["no atomaut on PATH", undefined],
] as const) {
  test(`${what} writes nothing, is printed, and does not fail the play`, { skip: SKIP }, () => {
    const { status, out, records, homeHolds } = playRecordTasks({ atomaut });
    assert.equal(status, 0, out);
    assert.deepEqual(records, [], out);
    assert.deepEqual(homeHolds, [], "no fallback folder under HOME");
    assert.match(out, /did not answer with a path/);
  });
}

test("a job with no row does not ask atomaut", { skip: SKIP }, () => {
  const { status, out, records } = playRecordTasks({ row: null });
  assert.equal(status, 0, out);
  assert.deepEqual(records, []);
  assert.doesNotMatch(out, /No such file or directory|did not answer with a path/);
});

const answers = (status: number | null, stdout: string, error?: Error): AskAtomaut => () => ({ status, stdout, stderr: "", error });

test("defaultRecordDir asks `atomaut state:path lab-jobs` and takes its trimmed answer", () => {
  const asked: string[][] = [];
  const found = defaultRecordDir({ ask: (args) => { asked.push(args); return answers(0, "/var/state/lab-jobs\n")(args); } });
  assert.deepEqual(found, { dir: "/var/state/lab-jobs" });
  assert.deepEqual(asked, [["state:path", "lab-jobs"]]);
});

const SHA = "308b2de5bbd8a1f0c4e7d9b3a6f2e1d0c9b8a7f6";
const QUALIFY_ARGV = ["-e", "job=gate-stability", "-e", "worker=a11y-worker-2", "-e", "row=976", `--qualify-sha=${SHA}`];

/** `run()` under `--qualify-sha` with a recording poster and dispatch, and `ask` standing in for atomaut. */
async function qualify(ask: AskAtomaut, statuses: number[] = [], onDispatch: () => void = () => {}) {
  const posts: string[] = [], runs: (string | undefined)[] = [];
  let asks = 0, dispatches = 0, status = 1, exited: number | undefined, stderr = "";
  const poster: Poster = {
    post: ({ outcome, run }) => {
      if (run !== undefined) runs.push(run);
      const state = outcome && "started" in outcome ? "pending" : status === 0 ? "success" : "failure";
      posts.push(state);
      return { posted: true, payload: { state, context: "qualification", description: state } };
    },
    recordDir: () => { asks += 1; return defaultRecordDir({ ask }); },
    readRecord: readRecordInDir,
    layerRefs: () => ({ layer_refs: {} }),
    now: () => 0,
    say: () => {},
  };
  const realExit = process.exit;
  const realErr = process.stderr.write;
  process.exit = ((code: number) => { exited = code; throw new Error(`exit ${code}`); }) as never;
  process.stderr.write = ((line: string) => { stderr += line; return true; }) as never;
  try {
    await labJob(QUALIFY_ARGV, {
      catalogueText: text("ansible/lab-job.yml"), openIncident: () => null,
      readFleet: () => ({ refusal: null, workers: [{ name: "a11y-worker-2", url: "http://192.0.2.2:8765" }] }),
      checkFleet: async () => {}, expected: "hash", sourceDir: ROOT,
      dispatch: () => { dispatches += 1; onDispatch(); status = statuses.shift() ?? 1; return status; },
      qualify: poster,
    });
  } catch (error) {
    if (exited === undefined) throw error;
  } finally {
    process.exit = realExit;
    process.stderr.write = realErr;
  }
  return { posts, runs, asks, dispatches, exited, stderr };
}

for (const [what, ask] of [
  ["an empty answer", answers(0, "\n")],
  ["a relative answer", answers(0, "state/lab-jobs\n")],
  ["a non-zero exit", answers(3, "/var/state/lab-jobs\n")],
  ["a command that is not there", answers(null, "", new Error("spawnSync atomaut ENOENT"))],
] as const) {
  test(`--qualify-sha: ${what} is refused before anything is posted or dispatched`, async () => {
    const { posts, dispatches, exited, stderr } = await qualify(ask);
    assert.equal(exited, 3, stderr);
    assert.match(stderr, /^REFUSING --qualify-sha=: `atomaut state:path lab-jobs` did not answer with a path/);
    assert.deepEqual(posts, []);
    assert.equal(dispatches, 0);
  });
}

test("--qualify-sha: atomaut is asked once, and the first run and its re-run read the folder it named", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lab-job-record-read-"));
  try {
    let written = 0;
    const record = () => {
      written += 1;
      writeFileSync(join(dir, `gate-stability-run${written}.json`), JSON.stringify({ schema: 1, job: "gate-stability", row: 976, invocation: `run${written}` }));
    };
    const { posts, runs, asks } = await qualify(answers(0, `${dir}\n`), [2, 0], record);
    assert.equal(asks, 1);
    assert.equal(runs.length, 2);
    assert.match(String(runs[0]), /run1/);
    assert.match(String(runs[1]), /run2/);
    assert.deepEqual(posts, ["pending", "failure", "pending", "success"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The real entry point, so the `recordDir` it wires is the one under test. The failing `git` is what keeps a run that does NOT refuse here
 * away from the real fleet: the pins refuse next, with other words.
 */
test("lab:job --qualify-sha where atomaut fails refuses, and reaches neither `gh` nor `ansible-playbook`", () => {
  const tmp = mkdtempSync(join(tmpdir(), "lab-job-record-refuse-"));
  try {
    const [posted, dispatched] = ["posted", "dispatched"].map((name) => join(tmp, name));
    for (const [name, script] of [["atomaut", "exit 1"], ["git", "exit 1"], ["gh", `: > '${posted}'`], ["ansible-playbook", `: > '${dispatched}'`]]) {
      writeFileSync(join(tmp, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    }
    const run = spawnSync(process.execPath, [...process.execArgv, join(ROOT, "src/lab-job.ts"), ...QUALIFY_ARGV], {
      cwd: ROOT, encoding: "utf8", env: { ...process.env, PATH: `${tmp}${delimiter}${process.env.PATH}` },
    });
    assert.equal(run.status, 3, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stderr, /REFUSING --qualify-sha=: `atomaut state:path lab-jobs` did not answer with a path/);
    assert.equal(existsSync(posted), false);
    assert.equal(existsSync(dispatched), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

/** `lab:job`'s own entry point, dispatching to a fake `ansible-playbook`: no real lab is reached, and no record is read. */
test("lab:job without --qualify-sha never asks atomaut", () => {
  const tmp = mkdtempSync(join(tmpdir(), "lab-job-record-ask-"));
  try {
    const [asked, dispatched] = ["asked", "dispatched"].map((name) => join(tmp, name));
    writeFileSync(join(tmp, "atomaut"), `#!/bin/sh\n: > '${asked}'\necho /nonexistent\n`, { mode: 0o755 });
    writeFileSync(join(tmp, "ansible-playbook"), `#!/bin/sh\n: > '${dispatched}'\n`, { mode: 0o755 });
    const run = spawnSync(process.execPath, [...process.execArgv, join(ROOT, "src/lab-job.ts"), "-e", "job=no-such-job"], {
      cwd: ROOT, encoding: "utf8", env: { ...process.env, PATH: `${tmp}${delimiter}${process.env.PATH}` },
    });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    assert.equal(existsSync(dispatched), true, "the run got as far as the dispatch");
    assert.equal(existsSync(asked), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
