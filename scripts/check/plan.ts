/** What each form of `pnpm run check` runs, as a list of steps made from `stages.ts`. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { LAID_AT } from "./core.ts";
import type { Exec } from "./exec.ts";
import { changesSinceMain, selectTests, type Selection } from "./select.ts";
import { filesOfShard, judgeShard, type Shard } from "./shard.ts";
import { PACKAGE_TEST_COMMAND, PACKAGE_TEST_LIST, PACKAGE_TESTS, STAGES, type Part, type Stage } from "./stages.ts";

export interface Outcome {
  passed: boolean;
  /** Said under the step's line in the summary. */
  notes?: string[];
}

export interface Step {
  name: string;
  run: () => Outcome;
}

export interface Request {
  changed: boolean;
  part?: Part;
  /** With `part: "suite"`: the one share of the files to run. */
  shard?: Shard;
}

export interface Context {
  checkout: string;
  core: string;
  run: Exec;
  /** Package test files that take long alone, by their path in this repository, with the seconds measured. */
  slow: Readonly<Record<string, number>>;
  env: NodeJS.ProcessEnv;
}

const laid = (path: string): string => `${LAID_AT}/${path}`;
const includes = (files: readonly string[]): string[] => files.flatMap((file) => ["--include", laid(file)]);

/** The host's budget, where one is set: the suite starts no more workers than the run was given. */
function workers(env: NodeJS.ProcessEnv): string[] {
  return env.ATOMAUT_BUDGET_JOBS ? [`--pool.maxWorkers=${env.ATOMAUT_BUDGET_JOBS}`] : [];
}

/** A quick stage prints only when it fails; a test run streams. */
function quietStep(stage: Stage, context: Context): Step {
  return {
    name: stage.name,
    run: () => {
      const result = context.run(stage.command, stage.cwd === "core" ? context.core : context.checkout, { env: { CONTROL_CHECK_CORE: context.core } });
      if (!result.ok) process.stdout.write(`${result.output}\n`);
      return { passed: result.ok };
    },
  };
}

function packageTests(context: Context, args: readonly string[]): boolean {
  return context.run([...args, ...workers(context.env)], context.core, { stream: true }).ok;
}

function changedTestsStep(context: Context, selection: () => Selection): Step {
  return {
    name: "changed test files",
    run: () => {
      const { changedTests } = selection();
      if (changedTests.length === 0) return { passed: true, notes: ["no test file is changed"] };
      return { passed: packageTests(context, [...PACKAGE_TEST_COMMAND, ...includes(changedTests)]) };
    },
  };
}

/** Every package test but the changed ones, which the step before ran. */
function otherTestsStep(context: Context, selection: () => Selection): Step {
  return {
    name: "other package tests",
    run: () => {
      const excluded = selection().changedTests.flatMap((file) => ["--exclude", laid(file)]);
      return { passed: packageTests(context, [...PACKAGE_TEST_COMMAND, "--include", PACKAGE_TESTS, ...excluded]) };
    },
  };
}

/**
 * The package test files `rstest` lists, as paths in this repository. It colours the paths where `FORCE_COLOR` or `CI` is set, piped or not, and a
 * coloured line would otherwise read as no test.
 */
function listedTests(context: Context, args: readonly string[], what: string): string[] {
  const result = context.run([...PACKAGE_TEST_LIST, "--include", PACKAGE_TESTS, ...args], context.core);
  if (!result.ok) throw new Error(`could not list ${what}:\n${result.output}`);
  const prefix = `${LAID_AT}/`;
  return stripVTControlCharacters(result.output).split("\n").map((line) => line.trim()).filter((line) => line.startsWith(prefix) && line.endsWith(".test.ts"))
    .map((line) => line.slice(prefix.length));
}

/** The test files `rstest` finds reached by these sources. */
function reachedTests(context: Context, related: readonly string[]): string[] {
  return related.length === 0 ? [] : listedTests(context, ["--related", ...related.map(laid)], "the tests the change reaches");
}

/** Runs one shard's files, and judges it by the report the core's rstest config writes where `A11Y_RSTEST_SUMMARY_FILE` says. */
function runShard(context: Context, files: readonly string[]): Outcome {
  const folder = mkdtempSync(join(tmpdir(), "control-check-shard-"));
  try {
    const report = join(folder, "summary.json");
    const command = [...PACKAGE_TEST_COMMAND, ...includes(files), ...workers(context.env)];
    const { ok } = context.run(command, context.core, { stream: true, env: { A11Y_RSTEST_SUMMARY_FILE: report } });
    const verdict = judgeShard(existsSync(report) ? readFileSync(report, "utf8") : undefined, files.length);
    return { passed: ok && verdict.passed, notes: verdict.notes };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function shardStep(context: Context, name: string, shard: Shard): Step {
  return {
    name: `${name}, shard ${shard.index}/${shard.total}`,
    run: () => {
      const files = filesOfShard(listedTests(context, [], "the package's tests"), context.slow, shard);
      if (files.length === 0) return { passed: false, notes: ["no test file is assigned to this shard"] };
      return runShard(context, files);
    },
  };
}

function notRun(file: string, context: Context): string {
  return `NOT RUN (slow, ${context.slow[file]} s): ${file}. To run it: cd ${context.core} && ${[...PACKAGE_TEST_COMMAND, ...includes([file])].join(" ")}`;
}

/**
 * The other tests the change reaches. A slow one that is only reached is named and not run, so a pass is not mistaken for the whole; one whose fixture,
 * in its own folder, the change edits is run, as it was when the fixture was part of the test file.
 */
function reachedTestsStep(context: Context, selection: () => Selection): Step {
  return {
    name: "reached package tests",
    run: () => {
      const { changedTests, related, changedFixtures } = selection();
      const reached = reachedTests(context, related).filter((file) => !changedTests.includes(file));
      const harnessed = new Set(changedFixtures.map((fixture) => dirname(fixture)));
      const left = (file: string): boolean => file in context.slow && !harnessed.has(dirname(file));
      const notes = reached.filter(left).map((file) => notRun(file, context));
      const fast = reached.filter((file) => !left(file));
      if (fast.length === 0) return { passed: true, notes: notes.length > 0 ? notes : ["no other package test is reached"] };
      return { passed: packageTests(context, [...PACKAGE_TEST_COMMAND, ...includes(fast)]), notes };
    },
  };
}

function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}

export function planSteps({ changed, part, shard }: Request, context: Context): Step[] {
  const selection = once(() => selectTests(context.checkout, changesSinceMain(context.checkout, context.run)));
  const stages = STAGES.filter((stage) => !part || stage.part === part);
  return stages.flatMap((stage) => {
    if (stage.part === "quick") return [quietStep(stage, context)];
    // One part alone is CI's form: the suite in one call, or one shard of it.
    if (shard) return [shardStep(context, stage.name, shard)];
    if (part) return [{ name: stage.name, run: () => ({ passed: packageTests(context, stage.command) }) }];
    return [changedTestsStep(context, selection), changed ? reachedTestsStep(context, selection) : otherTestsStep(context, selection)];
  });
}
