/** A11-766: the control plane's own entry point (`remote.ts`) sends a long answer whole through a pipe that is read late. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobStore, newJobId } from "./store.ts";
import { STORE_VERSION } from "./types.ts";
import type { JobRequest } from "./types.ts";

const REMOTE = new URL("./remote.ts", import.meta.url).pathname;
const JOBS = 500;

test("`remote.ts list` of 500 jobs, read through a late pipe, arrives as whole JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-jobs-flush-"));
  try {
    const store = new JobStore(dir);
    for (let i = 0; i < JOBS; i++) {
      const id = newJobId(new Date(Date.UTC(2026, 11, 20, 9, 0, i)), () => (i % 4096).toString(16).padStart(3, "0"));
      const request: JobRequest = { version: STORE_VERSION, id, label: "A11-766", pages: ["https://x.test/a"], boxes: { kind: "count", count: 1 }, passes: 1,
        body: { steps: 600 }, freeze: null, submittedBy: "t@h", submittedAt: new Date(Date.UTC(2026, 11, 20, 9, 0, i)).toISOString() };
      store.writeRequest(request);
    }
    const text = execFileSync("sh", ["-c", 'A11Y_FLEET_JOBS_DIR="$1" node "$0" list --limit 1000 | (sleep 0.5; cat)', REMOTE, dir], { encoding: "utf8", maxBuffer: 1 << 25 });
    assert.ok(Buffer.byteLength(text) > 65_536, `the answer must be larger than a pipe holds: ${Buffer.byteLength(text)} bytes`);
    assert.equal((JSON.parse(text) as unknown[]).length, JOBS);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
