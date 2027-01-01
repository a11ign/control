/** What each form runs, on a throwaway checkout with a real git history and a stand-in for every program but git. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { type Exec, exec } from "./exec.ts";
import { git, inTmp, repository, write } from "./fixtures.ts";
import { planSteps, type Request } from "./plan.ts";
import { runSteps, type StepResult } from "./run.ts";
import { changesSinceMain, selectTests, type Selection } from "./select.ts";

const FILES = {
  "src/a.ts": "export const a = 1;\n",
  "src/a.test.ts": "import './a.ts';\n",
  "src/play.test.ts": 'read("ansible/deploy.yml");\n',
  "src/other-play.test.ts": 'read("ansible/redeploy.yml");\n',
  "src/walk.test.ts": "readdirSync(ansible);\n",
  "src/slow.test.ts": "import './a.ts';\n",
  "ansible/deploy.yml": "one\n",
  "ansible/files/old.ps1": "one\n",
  "scripts/cli.ts": "one\n",
  "src/names-cli.test.ts": 'spawn("cli.ts");\n',
};

function selected(change: (checkout: string) => void): Selection {
  let selection = { changedTests: [] as string[], related: [] as string[], changedFixtures: [] as string[] };
  inTmp((checkout) => {
    repository(checkout, FILES);
    git(checkout, "update-ref", "refs/remotes/origin/main", "HEAD");
    change(checkout);
    selection = selectTests(checkout, changesSinceMain(checkout, exec));
  });
  return selection;
}

test("a changed test file is run first, committed or not", () => {
  const committed = selected((checkout) => {
    write(checkout, { "src/a.test.ts": "import './a.ts'; // more\n" });
    git(checkout, "commit", "--quiet", "-am", "test");
    write(checkout, { "src/new.test.ts": "new\n" });
  });
  assert.deepEqual(committed.changedTests, ["src/a.test.ts", "src/new.test.ts"]);
});

test("a changed module is handed to --related", () => {
  assert.deepEqual(selected((checkout) => write(checkout, { "src/a.ts": "export const a = 2;\n" })), { changedTests: [], related: ["src/a.test.ts", "src/a.ts", "src/slow.test.ts", "src/walk.test.ts"], changedFixtures: [] });
}); // both tests name `a.ts`, so they are handed over with it

test("an edit of a `.ts` file reaches the test that scans the sources, and not a module that does", () => {
  const { related } = selected((checkout) => {
    write(checkout, { "src/scan.ts": "readdirSync(src);\n" });
    git(checkout, "add", "src/scan.ts");
    git(checkout, "commit", "--quiet", "-m", "a scanner that is no test");
    git(checkout, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(checkout, { "src/a.ts": "export const a = 2;\n" });
  });
  assert.ok(related.includes("src/walk.test.ts"), "the scanning test");
  assert.ok(!related.includes("src/scan.ts"), "not the scanning module");
});

test("a moved layer reaches the tests that list a directory and the module that names its file", () => {
  const { related } = selected((checkout) => {
    write(checkout, { "src/pins.ts": 'read("deploy-pins.json");\n', "deploy-pins.json": "{}\n" });
    git(checkout, "add", ".");
    git(checkout, "commit", "--quiet", "-m", "pins");
    git(checkout, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(checkout, { "deploy-pins.json": "{ }\n" });
  });
  assert.deepEqual(related, ["src/pins.ts", "src/walk.test.ts"]);
});

test("a changed playbook reaches the test that names it, and not one that names a longer name or only lists", () => {
  assert.deepEqual(selected((checkout) => write(checkout, { "ansible/deploy.yml": "two\n" })).related, ["src/play.test.ts", "src/walk.test.ts"]);
});

test("an added and a deleted file reach the tests that list a directory", () => {
  assert.deepEqual(selected((checkout) => write(checkout, { "ansible/files/new.ps1": "new\n" })).related, ["src/walk.test.ts"]);
  assert.deepEqual(selected((checkout) => rmSync(join(checkout, "ansible/files/old.ps1"))).related, ["src/walk.test.ts"]);
  assert.deepEqual(selected((checkout) => rmSync(join(checkout, "src/a.test.ts"))), { changedTests: [], related: ["src/walk.test.ts"], changedFixtures: [] });
});

test("a file the core is never laid with reaches nothing", () => {
  assert.deepEqual(selected((checkout) => write(checkout, { "scripts/cli.ts": "two\n" })), { changedTests: [], related: [], changedFixtures: [] });
});

interface Ran {
  results: StepResult[];
  commands: string[];
  said: string[];
}

/** `reached` is what the stand-in `rstest list` answers. */
function ran(request: Request, change: Record<string, string>, reached: string[] | "fails" = [], env: NodeJS.ProcessEnv = {}): Ran {
  const commands: string[] = [];
  let results: StepResult[] = [];
  const said: string[] = [];
  inTmp((checkout) => {
    repository(checkout, FILES);
    git(checkout, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(checkout, change);
    const run: Exec = (command, cwd, options) => {
      if (command[0] === "git") return exec(command, cwd, options);
      commands.push(command.join(" ").replace("pnpm exec rstest ", "rstest ").replaceAll("packages/control/", "").replace(" --config scripts/rstest/rstest.config.ts", ""));
      const listing = command.includes("list");
      if (command.includes("rstest") && cwd !== "/core") return { ok: false, output: "rstest runs in the core" };
      if (listing && reached === "fails") return { ok: false, output: "the config does not load" };
      const listed = listing && reached !== "fails" ? reached.map((file) => (file.startsWith("..") ? file : `\x1b[90mpackages/control/\x1b[39m${file}`)) : [];
      return { ok: true, output: listed.join("\n") };
    };
    results = runSteps(planSteps(request, { checkout, core: "/core", run, slow: { "src/slow.test.ts": 700 }, env }), (line) => said.push(line), () => 0);
  });
  return { results, commands, said };
}

const QUICK = 5;

test("`--changed` runs the quick part, then the changed test files, then what they reach without the slow file, which it names", () => {
  const { results, commands } = ran({ changed: true }, { "src/a.ts": "2\n", "src/a.test.ts": "2\n" }, ["src/a.test.ts", "src/walk.test.ts", "src/slow.test.ts"]);
  assert.deepEqual(commands.slice(QUICK), [
    "rstest run --include src/a.test.ts",
    "rstest list --filesOnly --include **/*.test.ts --related src/a.test.ts src/a.ts src/slow.test.ts src/walk.test.ts",
    "rstest run --include src/walk.test.ts",
  ]);
  assert.match(results.at(-1)!.notes![0], /^NOT RUN \(slow, 700 s\): src\/slow\.test\.ts\. To run it: cd \/core && pnpm exec rstest run .*--include packages\/control\/src\/slow\.test\.ts$/);
});

test("a changed fixture runs the slow test in its own folder, and a fixture elsewhere does not", () => {
  const beside = ran({ changed: true }, { "src/slow.fixture.ts": "2\n" }, ["src/slow.test.ts"]);
  assert.equal(beside.commands.at(-1), "rstest run --include src/slow.test.ts");
  const elsewhere = ran({ changed: true }, { "src/other/slow.fixture.ts": "2\n" }, ["src/slow.test.ts"]);
  assert.match(elsewhere.results.at(-1)!.notes![0], /^NOT RUN/);
});

test("a changed slow test file is run", () => {
  const { commands } = ran({ changed: true }, { "src/slow.test.ts": "2\n" }, ["src/slow.test.ts"]);
  assert.equal(commands[QUICK], "rstest run --include src/slow.test.ts");
});

test("`--changed` with nothing reached passes and says so", () => {
  const { results, commands } = ran({ changed: true }, { "scripts/cli.ts": "2\n" });
  assert.equal(commands.length, QUICK);
  assert.deepEqual(results.slice(QUICK).map((result) => [result.passed, result.notes]), [[true, ["no test file is changed"]], [true, ["no other package test is reached"]]]);
});

test("the whole runs the changed test files first, then every other package test", () => {
  const { commands } = ran({ changed: false }, { "src/a.test.ts": "2\n" });
  assert.deepEqual(commands.slice(QUICK), ["rstest run --include src/a.test.ts", "rstest run --include **/*.test.ts --exclude src/a.test.ts"]);
});

test("`--part=quick` runs no package test, and `--part=suite` runs the suite in one call, with no more workers than the host's budget", () => {
  assert.equal(ran({ changed: false, part: "quick" }, {}).commands.length, QUICK);
  assert.deepEqual(ran({ changed: false, part: "suite" }, { "src/a.test.ts": "2\n" }).commands, ["rstest run --include **/*.test.ts"]);
  assert.deepEqual(ran({ changed: false, part: "suite" }, {}, [], { ATOMAUT_BUDGET_JOBS: "3" }).commands, ["rstest run --include **/*.test.ts --pool.maxWorkers=3"]);
});

test("a changed `package.json` or other laid file reaches the test that names it", () => {
  for (const file of ["package.json", "layers.json"]) {
    const { related } = selected((checkout) => write(checkout, { "src/names-laid.test.ts": `read("${file}");\n`, [file]: "{}\n" }));
    assert.ok(related.includes("src/names-laid.test.ts"), file);
  }
});

test("a quick stage runs where its stage says, is told where the core is, and prints only when it fails", () => {
  const calls: string[] = [];
  const said: string[] = [];
  const run: Exec = (command, cwd, options) => {
    calls.push(`${cwd} ${options?.env?.CONTROL_CHECK_CORE} ${options?.stream ?? false}`);
    return { ok: command.includes("tsc"), output: `output of ${command.join(" ")}` };
  };
  const write_ = process.stdout.write;
  process.stdout.write = (text: string | Uint8Array) => { said.push(String(text)); return true; };
  try {
    runSteps(planSteps({ changed: false, part: "quick" }, { checkout: "/checkout", core: "/core", run, slow: {}, env: {} }), () => {});
  } finally {
    process.stdout.write = write_;
  }
  assert.deepEqual(calls, ["/core /core false", "/core /core false", "/checkout /core false", "/checkout /core false", "/checkout /core false"]);
  assert.equal(said.length, 4, "the one that passed said nothing");
  assert.match(said[0], /^output of pnpm exec eslint/);
});

test("the suite streams, in the core", () => {
  const calls: string[] = [];
  const run: Exec = (_command, cwd, options) => { calls.push(`${cwd} ${options?.stream}`); return { ok: true, output: "" }; };
  runSteps(planSteps({ changed: false, part: "suite" }, { checkout: "/checkout", core: "/core", run, slow: {}, env: {} }), () => {});
  assert.deepEqual(calls, ["/core true"]);
});

test("a list that fails fails the stage, and only test files of the package are read from one that works", () => {
  const change = { "src/a.ts": "2\n" };
  const read = ran({ changed: true }, change, ["src/walk.test.ts", "src/note.md", "../outside/x.test.ts"]);
  assert.equal(read.commands.at(-1), "rstest run --include src/walk.test.ts");
  const failed = ran({ changed: true }, change, "fails");
  assert.ok(failed.said.some((line) => line.startsWith("could not list the tests the change reaches:\n")), failed.said.join("\n"));
  assert.deepEqual(failed.results.at(-1)!.passed, false);
});
