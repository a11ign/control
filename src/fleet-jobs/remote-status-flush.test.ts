/** A11-768: `remote.ts status` of a done job with many captures, the answer workers wait on, arrives whole through a pipe that is read late. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobStore, newJobId } from "./store.ts";
import { STORE_VERSION } from "./types.ts";
import type { CaptureEntry, JobRequest, JobStateFile } from "./types.ts";

const REMOTE = new URL("./remote.ts", import.meta.url).pathname;
const CAPTURES = 600;

test("`remote.ts status` of a done job whose answer is over 64 KiB, read through a late pipe, arrives as whole JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-jobs-status-flush-"));
  try {
    const store = new JobStore(dir);
    const at = new Date(Date.UTC(2026, 11, 20, 9, 0, 0));
    const id = newJobId(at, () => "a11");
    const request: JobRequest = { version: STORE_VERSION, id, label: "A11-768", pages: ["https://x.test/a"], boxes: { kind: "count", count: 1 }, passes: CAPTURES,
      body: { steps: 600 }, freeze: null, submittedBy: "t@h", submittedAt: at.toISOString() };
    store.writeRequest(request);
    const captures: CaptureEntry[] = Array.from({ length: CAPTURES }, (_, i) => ({
      page: "https://x.test/a", pass: i + 1, file: `results/a11y-worker-2/${String(i).padStart(4, "0")}.json`, box: "a11y-worker-2", status: "failed",
      startedAt: at.toISOString(), finishedAt: at.toISOString(), httpStatus: 500, error: `page opened a JavaScript alert dialog: ${"DataTables warning: table id=datatable - Ajax error. ".repeat(4)}` }));
    const state: JobStateFile = { version: STORE_VERSION, state: "done", boxes: ["a11y-worker-2"], readings: {}, dropped: [], captures, notes: [],
      startedAt: at.toISOString(), finishedAt: at.toISOString() };
    store.writeState(id, state);
    const text = execFileSync("sh", ["-c", 'A11Y_FLEET_JOBS_DIR="$1" node "$0" status "$2" | (sleep 0.5; cat)', REMOTE, dir, id], { encoding: "utf8", maxBuffer: 1 << 25 });
    assert.ok(Buffer.byteLength(text) > 65_536, `the answer must be larger than a pipe holds: ${Buffer.byteLength(text)} bytes`);
    const view = JSON.parse(text) as { state: string; failedCaptures: unknown[] };
    assert.equal(view.state, "done");
    assert.equal(view.failedCaptures.length, CAPTURES);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
