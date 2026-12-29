/**
 * A JOB THE OLD VERSION SUBMITTED IS READ BY THE NEW ONE (A11-1068). The service moves while jobs run, so a store format that today's code cannot read, or reads
 * differently, would reach jobs under way. `fixtures/store-versions/` holds an unfinished job of every readable version as it was stored; each is resumed by today's
 * code and ends complete. A new store version needs a stored job here, and a change to an old one needs a migration that keeps these passing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { m720q } from "../fleet-facts/facts.fixture.ts";
import { flush, harness } from "./runner.fixture.ts";
import { unreadableJobs } from "./service.ts";
import { READABLE_VERSIONS } from "./types.ts";
import type { JobRequest, JobStateFile } from "./types.ts";

const STORED = fileURLToPath(new URL("./fixtures/store-versions/", import.meta.url));
const stored = <T>(name: string, file: string): T => JSON.parse(readFileSync(join(STORED, name, file), "utf8")) as T;
const jobs = readdirSync(STORED).sort();

test("there is a stored job of every store version this code reads", () => {
  const held = new Set(jobs.map((name) => stored<JobRequest>(name, "request.json").version));
  assert.deepEqual(READABLE_VERSIONS.filter((version) => !held.has(version as JobRequest["version"])), []);
});

for (const name of jobs) {
  test(`${name}: a job stored unfinished is resumed and ends complete, with what it had captured left alone`, async () => {
    const folder = mkdtempSync(join(tmpdir(), "store-versions-"));
    const resumed = harness({ readFacts: async () => ({ changed: 0, output: m720q() }), factsFile: join(folder, "fleet-facts.json") });
    try {
      const { id } = stored<JobRequest>(name, "request.json");
      const before = stored<JobStateFile>(name, "state.json");
      cpSync(join(STORED, name), resumed.store.jobDir(id), { recursive: true, filter: (from) => !from.endsWith("/source") });
      // A `--same-box-as` job (version 5) is read with the job it names, which its folder holds under `source/`.
      const source = join(name, "source");
      if (existsSync(join(STORED, source))) cpSync(join(STORED, source), resumed.store.jobDir(stored<JobRequest>(source, "request.json").id), { recursive: true });
      assert.deepEqual(unreadableJobs(resumed.store), [], "what the install play asks before it moves");
      // A job that waits for a box takes it on a later look than the one that resumed it, and its run ends only when it has.
      for (let look = 0; look < 20 && resumed.state(id).state === "running"; look++) { await resumed.runner.tick(); await flush(); }
      const after = resumed.state(id);
      assert.equal(after.state, "done", after.reason ?? "");
      assert.deepEqual(after.captures.map((c) => c.status), after.captures.map(() => "done"));
      assert.equal(after.captures.length, before.captures.length, "none made twice and none lost");
      const kept = before.captures.filter((c) => c.status === "done");
      assert.ok(kept.length > 0, "the stored job has a capture that had ended");
      for (const entry of kept) {
        assert.equal(readFileSync(join(resumed.store.resultsDir(id), entry.file), "utf8"), readFileSync(join(STORED, name, "results", entry.file), "utf8"), entry.file);
        assert.ok(!resumed.asked.some((sent) => sent.page === entry.page && sent.box === entry.box), `${entry.page} was not sent again`);
      }
    } finally { resumed.done(); rmSync(folder, { recursive: true, force: true }); }
  });
}
