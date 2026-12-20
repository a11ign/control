/** A11-766: an answer written to a pipe and then exited on arrives whole. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const FIXTURE = new URL("./exit.fixture.ts", import.meta.url).pathname;
const ANSWER = new URL("./fixtures/a11-766-done-job-status.json", import.meta.url).pathname;
const WHOLE = statSync(ANSWER).size;
/** More than a pipe holds (64 KiB on Linux), so a reader that is not yet reading leaves bytes unwritten when the process exits. */
const MANY = 8;

/** What a reader that starts late receives from the fixture: the pipe is the shape `ssh` and the board's reads give stdout. */
const throughSlowPipe = (...args: string[]): string =>
  execFileSync("sh", ["-c", 'node "$0" "$@" | (sleep 0.5; cat)', FIXTURE, ...args], { encoding: "utf8", maxBuffer: 1 << 25 });

test("the 17 KB answer of a done job written to a pipe arrives whole", () => {
  const text = throughSlowPipe();
  assert.equal(Buffer.byteLength(text), WHOLE);
  const view = JSON.parse(text) as { id: string; state: string };
  assert.equal(view.state, "done");
  assert.equal(view.id, "fj-20261220T135136Z-060504");
});

test("an answer larger than the pipe, read by a late reader, arrives whole", () => {
  const text = throughSlowPipe("--times", String(MANY));
  assert.equal(text, `[${Array.from({ length: MANY }, () => readFileSync(ANSWER, "utf8").trim()).join(",")}]\n`);
  assert.equal((JSON.parse(text) as unknown[]).length, MANY);
});

test("the same answer through process.exit is cut short, so this harness shows the fault", () => {
  const text = throughSlowPipe("--times", String(MANY), "--raw");
  assert.ok(Buffer.byteLength(text) < MANY * WHOLE, `${Buffer.byteLength(text)} bytes arrived`);
});

test("a reader that closes early does not change the exit code", () => {
  const out = execFileSync("bash", ["-c", 'node "$0" --times 8 2>/dev/null | head -c 10 >/dev/null; echo "${PIPESTATUS[0]}"', FIXTURE], { encoding: "utf8" });
  assert.equal(out.trim(), "0");
});
