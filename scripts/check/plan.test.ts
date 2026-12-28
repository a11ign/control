/** What each form runs, on a throwaway checkout with a real git history and a stand-in for every program but git. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { type Exec, exec } from "./exec.ts";
import { git, inTmp, repository, write } from "./fixtures.ts";
import { planSteps, type Request } from "./plan.ts";
import { runSteps, type StepResult } from "./run.ts";
import { changesSinceMain, selectTests } from "./select.ts";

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

function selected(change: (checkout: string) => void): { changedTests: string[]; related: string[] } {
  let selection = { changedTests: [] as string[], related: [] as string[] };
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
  assert.deepEqual(selected((checkout) => write(checkout, { "src/a.ts": "export const a = 2;\n" })), { changedTests: [], related: ["src/a.test.ts", "src/a.ts", "src/slow.test.ts"] });
}); // both tests name `a.ts`, so they are handed over with it

test("a changed playbook reaches the test that names it, and not one that names a longer name or only lists", () => {
  assert.deepEqual(selected((checkout) => write(checkout, { "ansible/deploy.yml": "two\n" })).related, ["src/play.test.ts", "src/walk.test.ts"]);
});

test("an added and a deleted file reach the tests that list a directory", () => {
  assert.deepEqual(selected((checkout) => write(checkout, { "ansible/files/new.ps1": "new\n" })).related, ["src/walk.test.ts"]);
  assert.deepEqual(selected((checkout) => rmSync(join(checkout, "ansible/files/old.ps1"))).related, ["src/walk.test.ts"]);
  assert.deepEqual(selected((checkout) => rmSync(join(checkout, "src/a.test.ts"))), { changedTests: [], related: ["src/walk.test.ts"] });
});

test("a file the core is never laid with reaches nothing", () => {
  assert.deepEqual(selected((checkout) => write(checkout, { "scripts/cli.ts": "two\n" })), { changedTests: [], related: [] });
});

interface Ran {
  results: StepResult[];
  commands: string[];
}

/** `reached` is what the stand-in `rstest list` answers. */
function ran(request: Request, change: Record<string, string>, reached: string[] = [], env: NodeJS.ProcessEnv = {}): Ran {
  const commands: string[] = [];
  let results: StepResult[] = [];
  inTmp((checkout) => {
    repository(checkout, FILES);
    git(checkout, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(checkout, change);
    const run: Exec = (command, cwd, options) => {
      if (command[0] === "git") return exec(command, cwd, options);
      commands.push(command.join(" ").replace("pnpm exec rstest ", "rstest ").replaceAll("packages/control/", "").replace(" --config scripts/rstest/rstest.config.ts", ""));
      return { ok: true, output: command.includes("list") ? reached.map((file) => `\x1b[90mpackages/control/\x1b[39m${file}`).join("\n") : "" };
    };
    results = runSteps(planSteps(request, { checkout, core: "/core", run, slow: { "src/slow.test.ts": 700 }, env }), () => {}, () => 0);
  });
  return { results, commands };
}

const QUICK = 5;

test("`--changed` runs the quick part, then the changed test files, then what they reach without the slow file, which it names", () => {
  const { results, commands } = ran({ changed: true }, { "src/a.ts": "2\n", "src/a.test.ts": "2\n" }, ["src/a.test.ts", "src/walk.test.ts", "src/slow.test.ts"]);
  assert.deepEqual(commands.slice(QUICK), [
    "rstest run --include src/a.test.ts",
    "rstest list --filesOnly --include **/*.test.ts --related src/a.test.ts src/a.ts src/slow.test.ts",
    "rstest run --include src/walk.test.ts",
  ]);
  assert.match(results.at(-1)!.notes![0], /^NOT RUN \(slow, 700 s\): src\/slow\.test\.ts\. To run it: cd \/core && pnpm exec rstest run .*--include packages\/control\/src\/slow\.test\.ts$/);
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
