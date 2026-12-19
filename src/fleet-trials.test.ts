/** A11-731: a trial has an owner and a start, and a trial nobody owns is named. Pure, on text and on fake job lists. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterPutBack, putBackFromText, OWNER_GRACE_MS, TRIALS_PATH, ownershipOf, parseTrials, readTrialsCommand, recordsForDeploy, trialLines, trialStatuses, withTrials, withoutBoxes, writeTrialsCommand } from "./fleet-trials.ts";
import type { OwnerJob, TrialRecord } from "./fleet-trials.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-19T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const record = (box: string, startedAt: string, owner = "A11-724"): TrialRecord => ({ box, owner, release: "@a11ign/screenreader-worker@0.19.0", code: "trialcode0019", core: "c".repeat(40), startedAt });

test("records are written then read back, and a second trial on a box replaces its entry", () => {
  const first = recordsForDeploy({ boxes: ["a11y-worker-12", "a11y-worker-2"], owner: "A11-724", release: "r@1.0.0", code: "x", core: "c".repeat(40), startedAt: ago(HOUR) });
  const read = parseTrials(JSON.stringify(first));
  assert.deepEqual(read, { records: first });
  const second = withTrials(first, recordsForDeploy({ boxes: ["a11y-worker-12"], owner: "A11-731", release: "r@2.0.0", code: "y", core: "d".repeat(40), startedAt: ago(0) }));
  assert.deepEqual(second.map((r) => [r.box, r.owner]), [["a11y-worker-2", "A11-724"], ["a11y-worker-12", "A11-731"]]);
});

test("the put-back removes each box that reads back on the manifest, so a partial one leaves exactly the boxes still on trial", () => {
  const records = ["w2", "w3", "w4"].map((box) => record(box, ago(HOUR)));
  assert.deepEqual(withoutBoxes(records, ["w2", "w4"]).map((r) => r.box), ["w3"]);
  assert.deepEqual(withoutBoxes(records, ["w2", "w3", "w4"]), []);
});

test("an absent file is no trials, and a damaged one is unreadable, never no trials", () => {
  assert.deepEqual(parseTrials(""), { records: [] });
  assert.ok("unreadable" in parseTrials("{not json"));
  assert.ok("unreadable" in parseTrials(JSON.stringify([{ box: "w2" }])));
  assert.ok("unreadable" in parseTrials(JSON.stringify({ box: "w2" })));
});

test("the write command is atomic and the read command prints the same file, run through a real shell", () => {
  const dir = mkdtempSync(join(tmpdir(), "trials-"));
  try {
    const records = [record("w2", ago(HOUR))];
    const rewrite = (command: string) => command.split(TRIALS_PATH).join(join(dir, "trials.json")).replace("mkdir -p /var/lib/a11y-fleet-trials", `mkdir -p ${dir}`);
    execFileSync("sh", ["-c", rewrite(writeTrialsCommand(records))]);
    assert.deepEqual(parseTrials(readFileSync(join(dir, "trials.json"), "utf8")), { records });
    assert.equal(execFileSync("sh", ["-c", rewrite(readTrialsCommand())], { encoding: "utf8" }), readFileSync(join(dir, "trials.json"), "utf8"));
    writeFileSync(join(dir, "gone"), "");
    assert.equal(execFileSync("sh", ["-c", rewrite(readTrialsCommand()).replace("trials.json", "missing.json")], { encoding: "utf8" }), "");
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => writeTrialsCommand([record("w2; rm -rf /", ago(0))]));
});

const jobs = (...list: OwnerJob[]) => list;

test("a trial is owned while it started less than 2 h ago", () => {
  const own = ownershipOf({ record: record("w2", ago(HOUR)), jobs: jobs(), now: NOW });
  assert.equal(own.owned, true);
  assert.equal(own.unownedSince, null);
});

test("a trial is owned while its owner has a job queued or running, however old the trial", () => {
  for (const state of ["queued", "running"]) {
    assert.equal(ownershipOf({ record: record("w2", ago(30 * HOUR)), jobs: jobs({ state, finishedAt: null }), now: NOW }).owned, true, state);
  }
});

test("a trial is owned while its owner had a job end less than 2 h ago, and is unowned since 2 h after the latest end", () => {
  const recent = ownershipOf({ record: record("w2", ago(30 * HOUR)), jobs: jobs({ state: "done", finishedAt: ago(HOUR) }), now: NOW });
  assert.equal(recent.owned, true);
  const old = ownershipOf({ record: record("w2", ago(30 * HOUR)), jobs: jobs({ state: "done", finishedAt: ago(10 * HOUR) }, { state: "failed", finishedAt: ago(5 * HOUR) }), now: NOW });
  assert.equal(old.owned, false);
  assert.equal(old.unownedSince, ago(5 * HOUR - OWNER_GRACE_MS));
  assert.equal(old.lastSeen, ago(5 * HOUR));
});

test("a trial whose owner never ran a job is unowned 2 h after it started", () => {
  const own = ownershipOf({ record: record("w2", ago(15 * HOUR)), jobs: jobs(), now: NOW });
  assert.deepEqual([own.owned, own.unownedSince], [false, ago(13 * HOUR)]);
});

test("when the job list cannot be read the trial is `owner unread`, never owned", () => {
  const own = ownershipOf({ record: record("w2", ago(30 * HOUR)), jobs: null, now: NOW });
  assert.equal(own.owned, null);
  const [status] = trialStatuses({ records: [record("w2", ago(30 * HOUR))], jobsOf: () => null, now: NOW });
  assert.equal(status!.orphaned, false);
  assert.match(trialLines([status!], NOW)[0]!, /^TRIAL w2: .* for A11-724 since .*\(owner unread/);
});

test("an unowned trial is ORPHANED, and unowned means no fleet job for more than 2 h, and one owner's jobs are asked once", () => {
  let asked = 0;
  const jobsOf = (owner: string) => { asked += 1; return owner === "A11-724" ? [{ state: "done", finishedAt: ago(6 * HOUR) }] : [{ state: "done", finishedAt: ago(3 * HOUR) }]; };
  const statuses = trialStatuses({ records: [record("w2", ago(30 * HOUR)), record("w3", ago(30 * HOUR)), record("w4", ago(30 * HOUR), "A11-731")], jobsOf, now: NOW });
  assert.equal(asked, 2);
  assert.deepEqual(statuses.map((s) => [s.box, s.owned, s.orphaned]), [["w2", false, true], ["w3", false, true], ["w4", false, true]]);
  const lines = trialLines(statuses, NOW);
  assert.equal(lines[0], "TRIAL ORPHANED w2: A11-724 has had no fleet job for 6 h 0 min; put it back with pnpm run fleet:deploy");
  assert.equal(lines[2], "TRIAL ORPHANED w4: A11-731 has had no fleet job for 3 h 0 min; put it back with pnpm run fleet:deploy");
});

test("a put-back clears the records of the boxes its recap shows deployed, and keeps a failed box and a box outside --limit (A11-732)", () => {
  const record = (box: string): TrialRecord => ({ box, owner: "A11-732", release: "nvda-worker@0.19.0", code: "c", core: "d".repeat(40), startedAt: "2026-12-19T08:00:00.000Z" });
  const log = ["PLAY RECAP *********", "w2 : ok=20 changed=3 unreachable=0 failed=0", "w3 : ok=5 changed=0 unreachable=0 failed=1"].join("\n");
  const after = afterPutBack([record("w2"), record("w3"), record("w4")], log);
  assert.deepEqual(after.cleared, ["w2"]);
  assert.deepEqual(after.records.map((r) => r.box), ["w3", "w4"]);
});

test("the orphan threshold is 2 h of no fleet job, not 4: orphaned just past 2 h, not at 1 h 59 min (review of #183)", () => {
  const at = (minutes: number) => trialStatuses({ records: [record("w2", ago(30 * HOUR))], jobsOf: () => [{ state: "done", finishedAt: ago(minutes * 60_000) }], now: NOW })[0]!;
  assert.equal(at(119).orphaned, false);
  assert.equal(at(121).orphaned, true);
  assert.equal(trialStatuses({ records: [record("w2", ago(121 * 60_000))], jobsOf: () => [], now: NOW })[0]!.orphaned, true, "no job at all: 2 h after the start");
});

test("a trials file that exists and cannot be read fails the read, and is not read as no trials (review of #183)", () => {
  const dir = mkdtempSync(join(tmpdir(), "trials-"));
  try {
    mkdirSync(join(dir, "trials.json"));
    const command = readTrialsCommand().split(TRIALS_PATH).join(join(dir, "trials.json"));
    assert.throws(() => execFileSync("sh", ["-c", command], { encoding: "utf8", stdio: "pipe" }), "cat of a directory fails, so the exit status is non-zero");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a put-back reads the trials file whole or fails: unreadable text is not no records (review of #183)", () => {
  const log = ["PLAY RECAP *********", "w2 : ok=20 changed=3 unreachable=0 failed=0"].join("\n");
  assert.ok("unreadable" in putBackFromText("{not json", log));
  assert.deepEqual(putBackFromText("", log), { records: [], cleared: [] });
  const text = JSON.stringify([record("w2", ago(HOUR)), record("w3", ago(HOUR))]);
  const after = putBackFromText(text, log);
  assert.ok(!("unreadable" in after));
  assert.deepEqual(after.cleared, ["w2"]);
});
