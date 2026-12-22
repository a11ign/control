/** A11-835: the trial file and an owner's jobs, read from a temporary directory as the control plane reads its own disk. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownerJobsHere, readTrialsHere, trialReadingHere } from "./fleet-trials-here.ts";
import { JobStore } from "./fleet-jobs/store.ts";

function inTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "trials-here-"));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the trial file: whole records are read, no file is no trials, and one that cannot be read or parsed is unreadable", () => inTemp((dir) => {
  const path = join(dir, "trials.json");
  assert.deepEqual(readTrialsHere(path), { records: [] });
  const records = [{ box: "w2", owner: "A11-813", release: "r@1.0.0", code: "x", core: "c", startedAt: "2026-12-22T10:44:52.714Z", nvda: "2026.3.2" }];
  writeFileSync(path, JSON.stringify(records));
  assert.deepEqual(readTrialsHere(path), { records });
  writeFileSync(path, "{not json");
  assert.ok("unreadable" in readTrialsHere(path));
  mkdirSync(join(dir, "a-directory"));
  assert.ok("unreadable" in readTrialsHere(join(dir, "a-directory")));
}));

const A = "fj-20261222T010000Z-aaaaaa", B = "fj-20261222T020000Z-bbbbbb", C = "fj-20261222T030000Z-cccccc";
function storeWith(dir: string): JobStore {
  const store = new JobStore(dir);
  const base = { version: 1, boxes: [], readings: {}, dropped: [], captures: [], notes: [], startedAt: null };
  store.writeRequest({ version: 1, id: A, label: "A11-813" } as never);
  store.writeState(A, { ...base, state: "done", finishedAt: "2026-12-22T01:30:00.000Z" } as never);
  store.writeRequest({ version: 1, id: B, label: "A11-900" } as never);
  store.writeState(B, { ...base, state: "running", finishedAt: null } as never);
  store.writeRequest({ version: 1, id: C, label: "A11-813" } as never);
  return store;
}

test("an owner's jobs: only that owner's, and one the service has not started yet is queued", () => inTemp((dir) => {
  const store = storeWith(dir);
  assert.deepEqual(ownerJobsHere("A11-813", store), [{ state: "done", finishedAt: "2026-12-22T01:30:00.000Z" }, { state: "queued", finishedAt: null }]);
  assert.deepEqual(ownerJobsHere("A11-1", store), []);
}));

test("jobs that cannot be read are null, never fewer jobs; another owner's damaged state does not matter", () => inTemp((dir) => {
  const store = storeWith(dir);
  writeFileSync(join(store.jobDir(B), "state.json"), "{not json");
  assert.equal(ownerJobsHere("A11-813", store)?.length, 2);
  writeFileSync(join(store.jobDir(A), "state.json"), "{not json");
  assert.equal(ownerJobsHere("A11-813", store), null);
  writeFileSync(join(store.jobDir(B), "request.json"), "{not json");
  assert.equal(ownerJobsHere("A11-1", store), null, "a request that cannot be read may be this owner's");
  store.failUnreadable(B, "request.json is unreadable", "2026-12-22T02:30:00.000Z");
  assert.deepEqual(ownerJobsHere("A11-1", store), [], "a damaged request the service has settled does not block every owner for ever");
  assert.equal(ownerJobsHere("A11-1", { dir, list: () => { throw new Error("EACCES"); } } as unknown as JobStore), null);
}));

test("a host with no job store is not the control plane: its trials and jobs are unread, not none", () => inTemp((dir) => {
  const { trials, jobsOf } = trialReadingHere({ path: join(dir, "trials.json"), store: new JobStore(join(dir, "absent")) });
  assert.match("unreadable" in trials ? trials.unreadable : "", /the trials are on the control plane/);
  assert.equal(jobsOf("A11-813"), null);
  assert.deepEqual(trialReadingHere({ path: join(dir, "trials.json"), store: new JobStore(dir) }).trials, { records: [] }, "negative control");
}));
