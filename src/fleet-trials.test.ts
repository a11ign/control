/** A11-731: a trial has an owner and a start, and a trial nobody owns is named. Pure, on text and on fake job lists. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_TRIALS, TRIAL_MAX_MS, excuseTrials, withoutTrialDifferences, afterPutBack, putBackFromText, OWNER_GRACE_MS, TRIALS_PATH, ownershipOf, parseTrials, readTrialsCommand, recordsForDeploy, trialLines, trialStatuses, withTrials, withoutBoxes, writeTrialsCommand, NO_WORKER_TRIAL, isOwnNvdaOnly } from "./fleet-trials.ts";
import type { OwnerJob, TrialIdle, TrialIdleRead, TrialReading, TrialRecord } from "./fleet-trials.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-19T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const record = (box: string, startedAt: string, owner = "A11-724"): TrialRecord => ({ box, owner, release: "@a11ign/screenreader-worker@0.19.0", code: "trialcode0019", core: "c".repeat(40), startedAt });

test("records are written then read back, and a second trial on a box replaces its entry", () => {
  const first = recordsForDeploy({ boxes: ["a11y-worker-12", "a11y-worker-2"], owner: "A11-724", release: "r@1.0.0", code: "x", core: "c".repeat(40), nvda: "2026.3.2", startedAt: ago(HOUR) });
  const read = parseTrials(JSON.stringify(first));
  assert.deepEqual(read, { records: first });
  const second = withTrials(first, recordsForDeploy({ boxes: ["a11y-worker-12"], owner: "A11-731", release: "r@2.0.0", code: "y", core: "d".repeat(40), nvda: null, startedAt: ago(0) }));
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

/** What `deploy.yml`'s Report task prints for a box that got there, in ansible.cfg's YAML result format. */
const reportLine = (box: string) => [`ok: [${box}] => `, `    msg: ${box} at ${"d".repeat(40)} serving`, "        d27e9c0806f878a2 (expected d27e9c0806f878a2)"].join("\n");

test("A11-846: a box stopped by another box's failure is not put back, so its trial record stays", () => {
  const boxes = Array.from({ length: 11 }, (_, i) => `a11y-worker-${i + 2}`);
  const records = boxes.map((box) => record(box, ago(HOUR)));
  const log = ['fatal: [a11y-worker-9]: FAILED! => {"msg": "non-zero return code"}', "PLAY RECAP *********",
    ...boxes.map((box) => `${box} : ok=16 changed=2 unreachable=0 failed=${box === "a11y-worker-9" ? 1 : 0}`)].join("\n");
  const after = afterPutBack(records, log);
  assert.deepEqual(after.cleared, []);
  assert.deepEqual(after.records, records);
});

test("A11-846: a run that died before its recap does not borrow the run before it", () => {
  const earlier = [reportLine("w2"), "PLAY RECAP *********", "w2 : ok=20 changed=3 unreachable=0 failed=0"];
  assert.deepEqual(afterPutBack([record("w2", ago(HOUR))], earlier.join("\n")).cleared, ["w2"]);
  assert.deepEqual(afterPutBack([record("w2", ago(HOUR))], [...earlier, "PLAY [Deploy the worker code to the fleet] ****", "changed: [w2]"].join("\n")).cleared, []);
});

test("a put-back clears the records of the boxes it read back, and keeps a failed box and a box outside --limit (A11-732)", () => {
  const record = (box: string): TrialRecord => ({ box, owner: "A11-732", release: "nvda-worker@0.19.0", code: "c", core: "d".repeat(40), startedAt: "2026-12-19T08:00:00.000Z" });
  const log = [reportLine("w2"), "PLAY RECAP *********", "w2 : ok=20 changed=3 unreachable=0 failed=0", "w3 : ok=5 changed=0 unreachable=0 failed=1"].join("\n");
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
  const log = [reportLine("w2"), "PLAY RECAP *********", "w2 : ok=20 changed=3 unreachable=0 failed=0"].join("\n");
  assert.ok("unreadable" in putBackFromText("{not json", log));
  assert.deepEqual(putBackFromText("", log), { records: [], cleared: [] });
  const text = JSON.stringify([record("w2", ago(HOUR)), record("w3", ago(HOUR))]);
  const after = putBackFromText(text, log);
  assert.ok(!("unreadable" in after));
  assert.deepEqual(after.cleared, ["w2"]);
});

// --- A11-835: what a trial excuses -------------------------------------------------------------------------------------------------------------

const MANIFEST_CODE = "manifestcode";
const differs = (field: string, has: string | null, box = "w2") => ({ box, field, has });
const CODE = differs("Worker code", "trialcode0019");
const NVDA = differs("NVDA", "2026.3.2");
const young = (over: Partial<TrialRecord> = {}): TrialRecord => ({ ...record("w2", ago(HOUR)), nvda: "2026.3.2", ...over });
const owners = (jobList: OwnerJob[] | null, ...records: TrialRecord[]): TrialReading => ({ trials: { records }, jobsOf: () => jobList });
const judge = (differences: ReturnType<typeof differs>[], reading: TrialReading) => excuseTrials({ differences, manifestCode: MANIFEST_CODE, reading, now: NOW });
const excusedFields = (differences: ReturnType<typeof differs>[], reading: TrialReading) => judge(differences, reading).differences.filter(({ trial }) => trial).map(({ field }) => field);

test("A11-835: an owned trial excuses its worker code and its NVDA, by its owner's key", () => {
  assert.deepEqual(judge([CODE, NVDA], owners([], young())), { differences: [{ ...CODE, trial: "A11-724" }, { ...NVDA, trial: "A11-724" }], refusals: [] });
  assert.deepEqual(excusedFields([CODE, NVDA], NO_TRIALS), [], "negative control: no trial excuses nothing");
  assert.deepEqual(excusedFields([{ ...CODE, box: "w3" }], owners([], young())), [], "nor does another box's trial");
});

const NOT_EXCUSED: [string, ReturnType<typeof differs>[], TrialReading, string[], RegExp | null][] = [
  ["a third field", [CODE, differs("Edge", "157")], owners([], young()), ["Worker code"], null],
  ["another NVDA than the trial named", [CODE, differs("NVDA", "2025.1")], owners([], young()), ["Worker code"], null],
  ["an NVDA the box does not report", [CODE, differs("NVDA", null)], owners([], young()), ["Worker code"], null],
  ["an NVDA when the trial named none", [CODE, NVDA], owners([], young({ nvda: null })), ["Worker code"], null],
  ["another worker code", [differs("Worker code", "other"), NVDA], owners([], young()), [], /serves worker code other, not the trial's trialcode0019/],
  ["a box back on the manifest's code", [NVDA], owners([], young()), [], /serves worker code manifestcode/],
  ["no live owner", [CODE, NVDA], owners([{ state: "done", finishedAt: ago(3 * HOUR) }], young({ startedAt: ago(9 * HOUR) })), [], /A11-724 has had no fleet job for more than 2 h/],
  ["48 h, with the owner's job still running", [CODE, NVDA], owners([{ state: "running" }], young({ startedAt: ago(TRIAL_MAX_MS) })), [], /more than 48 h ago/],
  ["jobs that cannot be read", [CODE, NVDA], owners(null, young()), [], /fleet jobs of A11-724 could not be read/],
  ["a trial file that cannot be read", [CODE, NVDA], { trials: { unreadable: "not JSON" }, jobsOf: () => [] }, [], /^no trial is excused: not JSON$/],
];
for (const [name, differences, reading, excused, why] of NOT_EXCUSED) {
  test(`A11-835: drift, not trial: ${name}`, () => {
    assert.deepEqual(excusedFields(differences, reading), excused);
    const { refusals } = judge(differences, reading);
    if (why === null) assert.deepEqual(refusals, []);
    else assert.match(refusals.join("\n"), why);
  });
}

test("A11-835: a trial just under 48 h with a running job is still excused", () => {
  assert.deepEqual(excusedFields([CODE], owners([{ state: "running" }], young({ startedAt: ago(TRIAL_MAX_MS - 1) }))), ["Worker code"]);
});

test("A11-835: a record from before `nvda` is read, and excuses whatever NVDA its box has; a damaged `nvda` is unreadable", () => {
  const old = parseTrials(JSON.stringify([record("w2", ago(HOUR))]));
  assert.ok("records" in old);
  assert.deepEqual(excusedFields([CODE, differs("NVDA", "2025.1")], { trials: old, jobsOf: () => [] }), ["Worker code", "NVDA"]);
  assert.ok("records" in parseTrials(JSON.stringify([young({ nvda: null })])));
  assert.ok("unreadable" in parseTrials(JSON.stringify([{ ...young(), nvda: 2026 }])));
});

test("A11-835: a reading without its trials keeps only drift, and the rest of the reading", () => {
  const reading = { rows: ["w2"], drift: { unreadable: null, differences: [{ box: "w2", trial: "A11-724" }, { box: "w3" }] } };
  assert.deepEqual(withoutTrialDifferences(reading), { rows: ["w2"], drift: { unreadable: null, differences: [{ box: "w3" }] } });
});

test("A11-835: the TRIAL line says when a trial is too old to excuse its box", () => {
  const lineAt = (ms: number) => trialLines(trialStatuses({ records: [record("w2", ago(ms))], jobsOf: () => [{ state: "running" }], now: NOW }), NOW)[0]!;
  assert.match(lineAt(TRIAL_MAX_MS), /^TRIAL w2: .*\(older than 48 h: its box counts as off the manifest\)$/);
  assert.doesNotMatch(lineAt(TRIAL_MAX_MS - 1), /older than/);
});

const idleOf = (over: Partial<TrialIdle> = {}): TrialIdleRead => ({ boxes: [{ box: "w2", holder: "A11-724", idleSince: ago(42 * 60_000), waiting: [], ask: "none", askReason: null, keptUntil: null, keptReason: null, ...over }] });
const idleStatus = (idle: TrialIdleRead | null) => trialStatuses({ records: [record("w2", ago(HOUR))], jobsOf: () => [{ state: "running" }], now: NOW, idle });
const idleLine = (over: Partial<TrialIdle>): string => trialLines(idleStatus(idleOf(over)), NOW)[0]!.split("; ").slice(1).join("; ");

test("A11-1092: an idle trial box's line says how long, who waits and how the question to its holder stands", () => {
  const waiting = ["A11-1046"];
  assert.equal(idleLine({}), "idle 42 min");
  assert.equal(idleLine({ waiting }), "idle 42 min; A11-1046 waits for a box");
  assert.equal(idleLine({ waiting: ["A11-1046", "A11-1047"], ask: "not told yet" }), "idle 42 min; A11-1046, A11-1047 wait for a box; A11-724 not told yet");
  assert.equal(idleLine({ waiting, ask: "told 2026-12-19T11:55:00.000Z" }),
    "idle 42 min; A11-1046 waits for a box; A11-724 told 11:55Z, its trial here may be ended from 12:05Z unless it submits a job or keeps the box");
  assert.equal(idleLine({ ask: "ending" }), "idle 42 min; its trial here is being ended");
  assert.equal(idleLine({ ask: "could not be ended", askReason: "the read-back failed" }), "idle 42 min; its trial here could not be ended: the read-back failed");
  assert.equal(idleLine({ keptUntil: "2026-12-19T14:30:00.000Z", keptReason: "one more run" }), "idle 42 min; kept by A11-724 until 14:30Z: one more run");
  const [status] = idleStatus(idleOf({ waiting, ask: "not told yet" }));
  assert.deepEqual([status!.idleSince, status!.waiting, status!.ask, status!.keptUntil, status!.keptReason], [ago(42 * 60_000), waiting, "not told yet", null, null]);
});

test("A11-1092: a box in use, one not answered about, another holder's answer or none at all adds nothing to the line", () => {
  const plain = trialLines(idleStatus(null), NOW)[0]!;
  assert.doesNotMatch(plain, /idle/);
  for (const idle of [idleOf({ idleSince: null }), { boxes: [] }, { unread: "x" }, { boxes: [{ ...(idleOf() as Extract<TrialIdleRead, { boxes: unknown }>).boxes[0]!, holder: "A11-9" }] }]) {
    assert.equal(trialLines(idleStatus(idle), NOW)[0], plain);
  }
  assert.equal("idleSince" in idleStatus(null)[0]!, false);
});

test("A11-1092: an orphaned trial's line says it too", () => {
  const [line] = trialLines(trialStatuses({ records: [record("w2", ago(30 * HOUR))], jobsOf: () => [], now: NOW, idle: idleOf({ waiting: ["A11-1046"] }) }), NOW);
  assert.match(line!, /^TRIAL ORPHANED w2: .*fleet:deploy; idle 42 min; A11-1046 waits for a box$/);
});

test("A11-1092: each box's line takes that box's answer, not another of the same holder", () => {
  const box = (name: string, minutes: number) => ({ box: name, holder: "A11-724", idleSince: ago(minutes * 60_000), waiting: [], ask: "none", askReason: null, keptUntil: null, keptReason: null });
  const lines = trialLines(trialStatuses({ records: [record("w2", ago(HOUR)), record("w3", ago(HOUR))], jobsOf: () => [{ state: "running" }], now: NOW, idle: { boxes: [box("w3", 7), box("w2", 42)] } }), NOW);
  assert.match(lines[0]!, /w2: .*; idle 42 min$/);
  assert.match(lines[1]!, /w3: .*; idle 7 min$/);
});

const ownOnly = (): TrialRecord => ({ ...record("w2", ago(HOUR)), release: NO_WORKER_TRIAL, code: NO_WORKER_TRIAL, core: NO_WORKER_TRIAL, ownNvda: "a.addon (run 1)" });

test("A11-1094: a record of our NVDA alone is no worker trial: it excuses nothing and refuses nothing", () => {
  const judged = judge([CODE, NVDA], owners([], ownOnly()));
  assert.deepEqual([judged.refusals, judged.differences.filter(({ trial }) => trial)], [[], []]);
  assert.equal(isOwnNvdaOnly({ ...ownOnly(), release: "p@1" }), false);
  assert.equal(isOwnNvdaOnly(record("w2", ago(HOUR))), false);
});

test("A11-1094: the advice for an orphaned box names the command for each thing its record holds", () => {
  const advice = (over: Partial<TrialRecord>) => trialLines([{ ...record("w2", ago(HOUR)), ...over, owned: false, orphaned: true, unownedSince: ago(HOUR), lastSeen: ago(3 * HOUR) }], NOW)[0]!;
  const own = `pnpm run fleet:own-nvda -- --off --owner=${record("w2", ago(HOUR)).owner} --limit=w2`;
  assert.ok(advice(ownOnly()).endsWith(`put it back with ${own}`), advice(ownOnly()));
  // A11-1134: a box with both is put back by one command.
  const both = own.replace("--off", "--put-back");
  assert.ok(advice({ ownNvda: "a.addon (run 1)" }).endsWith(`put it back with ${both} --allow-protocol-change`), advice({ ownNvda: "a.addon (run 1)" }));
  assert.ok(advice({}).endsWith("put it back with pnpm run fleet:deploy"));
});
