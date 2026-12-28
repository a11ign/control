/** How the package's test files are shared out, and when a shard is not a pass. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import type { Exec } from "./exec.ts";
import { planSteps } from "./plan.ts";
import { runSteps } from "./run.ts";
import { filesOfShard, judgeShard, parseShard } from "./shard.ts";

const WEIGHTS = { "src/a.test.ts": 700, "src/b.test.ts": 500, "src/c.test.ts": 180, "src/d.test.ts": 170 };
const FILES = [...Object.keys(WEIGHTS), ...["e", "f", "g", "h", "i"].map((name) => `src/${name}.test.ts`)];
const shares = (files: readonly string[], total: number) => Array.from({ length: total }, (_, index) => filesOfShard(files, WEIGHTS, { index: index + 1, total }));

test("every file is in exactly one shard, whatever the count", () => {
  for (const total of [1, 2, 3, 4, 5]) assert.deepEqual(shares(FILES, total).flat().sort(), [...FILES].sort(), `${total}`);
});

test("every runner computes the same split, whatever order the files are listed in", () => {
  assert.deepEqual(shares([...FILES].reverse(), 3), shares(FILES, 3));
});

test("the longest go first, each to the lightest shard, an unlisted file weighing 2 s, ties by path", () => {
  assert.deepEqual(shares(FILES, 3), [
    ["src/a.test.ts"],
    ["src/b.test.ts"],
    ["src/c.test.ts", "src/d.test.ts", "src/e.test.ts", "src/f.test.ts", "src/g.test.ts", "src/h.test.ts", "src/i.test.ts"],
  ]);
  // Two files of one weight: the first by path is placed first, on the first shard.
  assert.deepEqual(shares(["src/z.test.ts", "src/y.test.ts"], 2), [["src/y.test.ts"], ["src/z.test.ts"]]);
});

test("the order is by weight and not by path, and a file not listed weighs 2 s", () => {
  const weights = { "src/z.test.ts": 5 };
  const files = ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts", "src/z.test.ts"];
  // z goes first although it is last by path; the three unlisted then weigh 6 s together, so all of them stay beside it on the other shard.
  assert.deepEqual([1, 2].map((index) => filesOfShard(files, weights, { index, total: 2 })), [["src/z.test.ts"], ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"]]);
});

test("the last shard of n, and the only one of one, are shards", () => {
  assert.deepEqual(parseShard("3/3"), { index: 3, total: 3 });
  assert.deepEqual(parseShard("1/1"), { index: 1, total: 1 });
});

const report = (summary: { testFiles: number; passedTests: number; skippedTests?: number }, files: [string, number[]][] = []) =>
  JSON.stringify({ summary: { skippedTests: 0, ...summary }, files: files.map(([testPath, durations]) => ({ testPath, results: durations.map((duration) => ({ duration })) })) });

test("a shard passes with the files it was given, and says its counts and its ten slowest files", () => {
  const files: [string, number[]][] = Array.from({ length: 11 }, (_, index) => [`f${index}`, [index * 1000, 400]]);
  const { passed, notes } = judgeShard(report({ testFiles: 11, passedTests: 20, skippedTests: 2 }, files), 11);
  assert.equal(passed, true);
  assert.deepEqual(notes.slice(0, 4), ["11 files, 20 tests passed, 2 skipped", "slowest files:", "  10 s f10", "  9 s f9"]);
  assert.equal(notes.length, 12, "ten files and no eleventh");
});

test("one test that passed is enough", () => {
  assert.equal(judgeShard(report({ testFiles: 1, passedTests: 1 }), 1).passed, true);
});

test("a shard with no summary, no test that passed, or another number of files than assigned is not a pass", () => {
  assert.deepEqual(judgeShard(undefined, 3), { passed: false, notes: ["rstest wrote no summary, so nothing shows what ran"] });
  const skipped = judgeShard(report({ testFiles: 3, passedTests: 0, skippedTests: 9 }), 3);
  assert.equal(skipped.passed, false);
  assert.match(skipped.notes[0], /no test passed/);
  for (const testFiles of [2, 4]) {
    const other = judgeShard(report({ testFiles, passedTests: 9 }), 3);
    assert.equal(other.passed, false, `${testFiles}`);
    assert.equal(other.notes[0], `${testFiles} files were run, and 3 were assigned`);
  }
});

interface Stand { listed: string[]; summary?: string; exit?: boolean }

/** One shard's step, with a stand-in `rstest` that lists `listed` and writes `summary` where it is told to. */
function shardRun({ listed, summary, exit = true }: Stand, index = 1, total = 1, env: NodeJS.ProcessEnv = {}) {
  const runs: string[][] = [];
  const commands: string[] = [];
  const run: Exec = (command, _cwd, options) => {
    if (command.includes("list")) return { ok: true, output: listed.map((file) => `\x1b[90mpackages/control/\x1b[39m${file}`).join("\n") };
    commands.push(command.join(" "));
    runs.push(command.filter((_, at) => command[at - 1] === "--include"));
    assert.equal(options?.stream, true);
    if (summary) writeFileSync(options!.env!.A11Y_RSTEST_SUMMARY_FILE, summary);
    return { ok: exit, output: "" };
  };
  const steps = planSteps({ changed: false, part: "suite", shard: { index, total } }, { checkout: "/checkout", core: "/core", run, slow: WEIGHTS, env });
  const [result, ...more] = runSteps(steps, () => {}, () => 0);
  assert.deepEqual(more, []);
  return { result, runs, commands };
}

test("a shard runs its own share of the listed files", () => {
  const { result, runs } = shardRun({ listed: FILES, summary: report({ testFiles: 1, passedTests: 4 }) }, 2, 3);
  assert.deepEqual(runs, [["packages/control/src/b.test.ts"]]);
  assert.equal(result.name, "package tests, shard 2/3");
  assert.equal(result.passed, true);
});

test("a shard's files are run by the package's test command, with the host's workers, and its step says what the report says", () => {
  const stand = { listed: ["src/a.test.ts"], summary: report({ testFiles: 1, passedTests: 4 }) };
  const { result, commands } = shardRun(stand, 1, 1, { ATOMAUT_BUDGET_JOBS: "3" });
  assert.deepEqual(commands, ["pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include packages/control/src/a.test.ts --pool.maxWorkers=3"]);
  assert.equal(result.notes![0], "1 files, 4 tests passed, 0 skipped");
});

test("a list that fails fails the shard and says what could not be listed", () => {
  const said: string[] = [];
  const run: Exec = () => ({ ok: false, output: "the config does not load" });
  const steps = planSteps({ changed: false, part: "suite", shard: { index: 1, total: 1 } }, { checkout: "/checkout", core: "/core", run, slow: {}, env: {} });
  const [result] = runSteps(steps, (line) => said.push(line), () => 0);
  assert.equal(result.passed, false);
  assert.ok(said.includes("could not list the package's tests:\nthe config does not load"), said.join("\n"));
});

test("a shard fails when rstest fails, when rstest writes no summary, and before rstest starts when it is assigned no file", () => {
  const listed = ["src/a.test.ts"];
  assert.equal(shardRun({ listed, summary: report({ testFiles: 1, passedTests: 4 }), exit: false }).result.passed, false);
  assert.equal(shardRun({ listed }).result.passed, false);
  const empty = shardRun({ listed }, 2, 2);
  assert.deepEqual([empty.result.passed, empty.result.notes, empty.runs], [false, ["no test file is assigned to this shard"], []]);
});
