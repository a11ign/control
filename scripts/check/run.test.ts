import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./cli.ts";
import { exitCode, runSteps, summary } from "./run.ts";

test("a failure does not stop the next step, each is summed up in a line, and the exit code is 1", () => {
  const ran: string[] = [];
  const step = (name: string, passed: boolean) => ({ name, run: () => { ran.push(name); return { passed }; } });
  let time = 0;
  const said: string[] = [];
  const results = runSteps(
    [step("lint", false), { name: "types", run: () => { throw new Error("no origin/main"); } }, step("tests", true)],
    (line) => said.push(line),
    () => (time += 2000),
  );
  assert.deepEqual(ran, ["lint", "tests"]);
  assert.deepEqual(summary(results), ["FAILED 2s lint", "FAILED 2s types", "passed 2s tests"]);
  assert.ok(said.includes("no origin/main"), "a step that threw says why");
  assert.equal(exitCode(results), 1);
});

test("all passed is exit 0, and a step's notes are said under its line", () => {
  const results = runSteps([{ name: "tests", run: () => ({ passed: true, notes: ["NOT RUN (slow): x"] }) }], () => {}, () => 0);
  assert.equal(exitCode(results), 0);
  assert.deepEqual(summary(results), ["passed 0s tests", "  NOT RUN (slow): x"]);
});

test("the flags of the command, with pnpm's bare `--`, and an unknown one is an error", () => {
  assert.deepEqual(parseArgs([]), { changed: false });
  assert.deepEqual(parseArgs(["--", "--changed"]), { changed: true });
  assert.deepEqual(parseArgs(["--part=suite"]), { changed: false, part: "suite" });
  assert.throws(() => parseArgs(["--chnaged"]), /unknown argument "--chnaged"/);
  assert.throws(() => parseArgs(["--part=all"]), /unknown argument/);
  assert.throws(() => parseArgs(["--changed", "--part=quick"]), /do not go together/);
  assert.deepEqual(parseArgs(["--part=suite", "--shard=2/3"]), { changed: false, part: "suite", shard: { index: 2, total: 3 } });
  for (const value of ["0/3", "4/3", "a/3", "1", "1/3/5", "1.5/3", ""]) assert.throws(() => parseArgs(["--part=suite", `--shard=${value}`]), /--shard takes <i>\/<n>/, value);
  for (const args of [["--shard=1/3"], ["--part=quick", "--shard=1/3"], ["--changed", "--shard=1/3"]]) assert.throws(() => parseArgs(args), /--shard goes with --part=suite only/, args.join(" "));
});

test("run through a symlink the command still runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "control-check-link-"));
  try {
    symlinkSync(fileURLToPath(new URL("./cli.ts", import.meta.url)), join(dir, "cli.ts"));
    const run = spawnSync(process.execPath, [join(dir, "cli.ts"), "--nope"], { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /unknown argument "--nope"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("importing the command runs nothing", () => {
  const source = `await import(${JSON.stringify(new URL("./cli.ts", import.meta.url).href)}); process.stdout.write("imported");`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", source], { encoding: "utf8" });
  assert.deepEqual([run.status, run.stdout, run.stderr], [0, "imported", ""]);
});
