/** A11-818: `fleet:status --json` written to a pipe arrives whole. `exit.test.ts` proves the helper; this proves the command calls it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const ENTRY = fileURLToPath(new URL("./fleet-status.ts", import.meta.url));
/** Enough boxes that the report is larger than a pipe holds. */
const BOXES = 150;
const LINUX_PIPE_BYTES = 65_536;
/** Longer than the command takes to write, and well under `FLUSH_LIMIT_MS`: a reader that starts early would let a bare `process.exit` pass. */
const READER_DELAY_SECONDS = 3;
const EXECUTABLE = 0o755;
const MAX_ANSWER_BYTES = 33_554_432;

function layFailingSsh(directory: string): void {
  writeFileSync(join(directory, "ssh"), "#!/bin/sh\nexit 255\n");
  chmodSync(join(directory, "ssh"), EXECUTABLE);
}

/** No real machine: every probe is refused at once on loopback, `ssh` is the stand-in in `standIns`, and the control host is a documentation address. */
function runThroughLateReader(standIns: string) {
  const workers = Array.from({ length: BOXES }, (_, box) => `http://127.0.0.1:1/?${box}`);
  const pipeline = `"$0" "$1" --json | (sleep ${READER_DELAY_SECONDS}; cat); exit "\${PIPESTATUS[0]}"`;
  return spawnSync("bash", ["-c", pipeline, process.execPath, ENTRY], {
    encoding: "utf8",
    maxBuffer: MAX_ANSWER_BYTES,
    env: {
      ...process.env,
      PATH: `${standIns}${delimiter}${process.env.PATH}`,
      A11Y_WORKERS: workers.join(","),
      A11Y_CONTROL_HOST: "192.0.2.1",
      // The two variables win over the file (`readSwitchConfig`), so a shell that has them would reach the real switch.
      A11Y_SWITCH_HOST: "",
      A11Y_SWITCH_COMMUNITY: "",
      A11Y_SWITCH_FILE: "/nonexistent",
    },
  });
}

test("fleet:status --json larger than a pipe holds, read late, arrives whole and keeps its exit code", () => {
  const standIns = mkdtempSync(join(tmpdir(), "fleet-status-exit-"));
  try {
    layFailingSsh(standIns);
    const run = runThroughLateReader(standIns);
    const bytes = Buffer.byteLength(run.stdout);
    assert.ok(bytes > LINUX_PIPE_BYTES, `${bytes} bytes arrived; stderr: ${run.stderr}`);
    const report = JSON.parse(run.stdout) as { rows: unknown[]; switch: { lines: string[] } };
    assert.equal(report.rows.length, BOXES);
    assert.match(report.switch.lines.join("\n"), /no switch configured/);
    assert.equal(run.status, 1, "nothing answered");
  } finally {
    rmSync(standIns, { recursive: true, force: true });
  }
});
