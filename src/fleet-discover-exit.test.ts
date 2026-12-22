/** A11-855: `fleet:discover --json` written to a pipe arrives whole. `fleet-jobs/exit.test.ts` proves the helper; this proves the command calls it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

/** A scan covers 254 addresses, and all of `127.0.0.0/8` answers on Linux only. */
const SKIP = process.platform === "linux" ? false : "needs all of 127.0.0.0/8 to answer, which only Linux does";
const HOSTS = 254;
const LINUX_PIPE_BYTES = 65_536;
/** Makes 254 findings larger than a pipe holds. */
const PADDING_BYTES = 300;
/** Longer than the command takes to write, and well under `FLUSH_LIMIT_MS`: a reader that starts early would let a bare `process.exit` pass. */
const READER_DELAY_SECONDS = 3;
const EXECUTABLE = 0o755;
const MAX_ANSWER_BYTES = 33_554_432;
const EMPTY_WORKER_GROUP = "all:\n  children:\n    a11y_workers:\n      hosts:\n";

/**
 * The command reads `../ansible/inventory.yml` beside its own `src`, so a copy of `src` gets its own and the checkout is never written.
 * The stand-in `ip` keeps the host's neighbour table out of the run.
 */
function layStandInCheckout(directory: string, inventory: string): string {
  cpSync(fileURLToPath(new URL(".", import.meta.url)), join(directory, "src"), { recursive: true });
  writeFileSync(join(directory, "package.json"), JSON.stringify({ type: "module" }));
  mkdirSync(join(directory, "ansible"));
  writeFileSync(join(directory, "ansible", "inventory.yml"), inventory);
  writeFileSync(join(directory, "ip"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(directory, "ip"), EXECUTABLE);
  return join(directory, "src", "fleet-discover.ts");
}

/** Every loopback address is a worker. */
async function serveHealth(): Promise<Server> {
  const body = JSON.stringify({ code: "x".repeat(PADDING_BYTES) });
  const server = createServer((_, response) => response.setHeader("content-type", "application/json").end(body));
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  return server;
}

/** Asynchronous because the workers are served by this process. The pipe is `bash`'s: Node's own child stdout is not the same kind. */
function runThroughLateReader(entry: string, standIns: string, flags: string) {
  const pipeline = `"$0" "$1" --cidr=127.0.0 ${flags} | (sleep ${READER_DELAY_SECONDS}; cat); exit "\${PIPESTATUS[0]}"`;
  const options = { maxBuffer: MAX_ANSWER_BYTES, env: { ...process.env, PATH: `${standIns}${delimiter}${process.env.PATH}` } };
  return new Promise<{ status: unknown; stdout: string; stderr: string }>((resolve) => {
    execFile("bash", ["-c", pipeline, process.execPath, entry], options,
      (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout, stderr }));
  });
}

/** Lays the stand-in checkout and its workers, runs the command with `flags` against them, and removes both. */
async function discover(flags: string, inventory = EMPTY_WORKER_GROUP) {
  // The real path: the command runs `main()` only when `argv[1]` is the path it was loaded from, which a symlinked `TMPDIR` is not.
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "fleet-discover-exit-")));
  let server: Server | undefined;
  try {
    const entry = layStandInCheckout(directory, inventory);
    server = await serveHealth();
    return await runThroughLateReader(entry, directory, `--port=${(server.address() as AddressInfo).port} ${flags}`);
  } finally {
    server?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** `/etc/a11ign/inventory.yml`, where a machine has one, is read instead and adds `absent` rows. */
function unknownWorkers(stdout: string): number {
  const report = JSON.parse(stdout) as { findings: { state: string }[] };
  return report.findings.filter((finding) => finding.state === "unknown").length;
}

test("fleet:discover --json larger than a pipe holds, read late, arrives whole and keeps its exit code", { skip: SKIP }, async () => {
  const run = await discover("--json");
  const bytes = Buffer.byteLength(run.stdout);
  assert.ok(bytes > LINUX_PIPE_BYTES, `${bytes} bytes arrived; stderr: ${run.stderr}`);
  assert.equal(unknownWorkers(run.stdout), HOSTS);
  assert.equal(run.status, 1, "unknown workers are a mismatch");
});

test("fleet:discover --json --enroll keeps stdout to the JSON and says what it enrolled on stderr", { skip: SKIP }, async () => {
  const run = await discover("--json --enroll");
  assert.equal(unknownWorkers(run.stdout), HOSTS);
  assert.match(run.stderr, /ENROLLED a11y-worker-/);
  assert.equal(run.status, 0, "an enrolled worker is no longer a mismatch");
});

test("fleet:discover --json --enroll that cannot enrol still delivers the whole report and fails", { skip: SKIP }, async () => {
  const run = await discover("--json --enroll", "all:\n  children: {}\n");
  assert.equal(unknownWorkers(run.stdout), HOSTS);
  assert.match(run.stderr, /declares no `a11y_workers:` group/);
  assert.equal(run.status, 1, "a thrown enrolment is a failure");
});
