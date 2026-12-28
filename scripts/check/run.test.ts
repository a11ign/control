import { test } from "node:test";
import assert from "node:assert/strict";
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
});
