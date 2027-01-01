/**
 * A11-735: the sweep, with a fake reading, a fake wake, a fake job store and a temporary record path. Nothing reaches a box.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweep, sweepDue, readJobEnds, playGuard } from "./fleet-sweep.ts";
import type { SweepDeps } from "./fleet-sweep.ts";
import { readSinceFile, writeSinceRecord } from "./fleet-since.ts";
import type { SinceReading, SinceRecord } from "./fleet-since.ts";
import { JobStore } from "./fleet-jobs/store.ts";

const NOW = new Date("2026-12-19T12:00:00.000Z");
const HOUR = 3_600_000;
const ago = (hours: number): string => new Date(NOW.getTime() - hours * HOUR).toISOString();
const record = (sweptAt: string): SinceRecord => ({ version: 1, sweptAt, boxes: {} });
const rows = (states: Record<string, string>): SinceReading =>
  ({ rows: Object.entries(states).map(([name, state]) => ({ name: `${name}  192.0.2.9`, state })), drift: { unreadable: null, differences: [] } });

test("due rules: no record, 24 h, a job ended since the sweep; not due for a job that ended before it, or a younger record", () => {
  const none = { endedAt: [] as string[] };
  assert.equal(sweepDue({ record: null, jobs: none, now: NOW }), true, "no record");
  assert.equal(sweepDue({ record: record(ago(24)), jobs: none, now: NOW }), true, "24 h old");
  assert.equal(sweepDue({ record: record(ago(23)), jobs: none, now: NOW }), false, "negative control: 23 h old, no job");
  assert.equal(sweepDue({ record: record(ago(5)), jobs: { endedAt: [ago(1)] }, now: NOW }), true, "a job ended since");
  assert.equal(sweepDue({ record: record(ago(5)), jobs: { endedAt: [ago(6)] }, now: NOW }), false, "a job ended before");
  assert.equal(sweepDue({ record: record(ago(5)), jobs: { unreadable: "EACCES" }, now: NOW }), false, "an unreadable store leaves only the daily rule");
  assert.equal(sweepDue({ record: record(ago(25)), jobs: { unreadable: "EACCES" }, now: NOW }), true, "and the daily rule still fires");
});

test("readJobEnds reads finishedAt of done, failed and cancelled jobs from a real store, skips running ones, and names an unreadable one", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-store-"));
  try {
    const store = new JobStore(dir);
    const base = { version: 1, boxes: [], readings: {}, dropped: [], captures: [], notes: [], startedAt: null };
    const state = (s: string, finishedAt?: string) => ({ ...base, state: s, ...(finishedAt ? { finishedAt } : {}) }) as never;
    store.writeState("fj-20261219T010000Z-aaaaaa", state("done", "2026-12-19T01:30:00.000Z"));
    store.writeState("fj-20261219T020000Z-bbbbbb", state("running"));
    store.writeState("fj-20261219T030000Z-cccccc", state("cancelled", "2026-12-19T03:30:00.000Z"));
    store.writeState("fj-20261219T040000Z-dddddd", state("failed", "2026-12-19T04:30:00.000Z"));
    writeFileSync(join(store.jobDir("fj-20261219T040000Z-dddddd"), "state.json"), "{not json");
    const unreadable = readJobEnds(store);
    assert.ok("unreadable" in unreadable && /fj-20261219T040000Z-dddddd/.test(unreadable.unreadable), "an unreadable job state is named, not read as no job");
    rmSync(store.jobDir("fj-20261219T040000Z-dddddd"), { recursive: true, force: true });
    assert.deepEqual(readJobEnds(store), { endedAt: ["2026-12-19T01:30:00.000Z", "2026-12-19T03:30:00.000Z"] });
    assert.ok("unreadable" in readJobEnds({ list: () => { throw new Error("EACCES"); } } as unknown as JobStore));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A11-835: a box off the build for its trial gets no overdue line; the record keeps its time, and one not on trial is said", async () => {
  const boxes = Object.fromEntries(["a11y-worker-2", "a11y-worker-3"].map((box) => [box, { unreachableSince: null, offBuildSince: ago(9), offBuildFields: ["Worker code" as const] }]));
  const off = { ...rows({ "a11y-worker-2": "ready", "a11y-worker-3": "ready" }),
    drift: { unreadable: null, differences: [{ box: "a11y-worker-2", field: "Worker code" as const, trial: "A11-813" }, { box: "a11y-worker-3", field: "Worker code" as const }] } };
  const h = harness({ readings: [off], previous: () => ({ record: { version: 1, sweptAt: ago(25), boxes } }) });
  assert.equal(await sweep(h.deps), 0);
  assert.equal(h.lines.some((line) => line.startsWith("a11y-worker-2")), false, h.lines.join("\n"));
  assert.equal(h.lines.some((line) => /^a11y-worker-3 {2}off the fleet's build 9 h/.test(line)), true);
  assert.equal(h.written[0]?.boxes["a11y-worker-2"]?.offBuildSince, ago(9));
});

type Harness = { deps: SweepDeps; woken: string[][]; written: SinceRecord[]; lines: string[]; readings: number; };

function harness(options: { readings: SinceReading[]; previous?: SweepDeps["readPrevious"]; jobs?: SweepDeps["jobs"]; }): Harness {
  const h: Harness = { deps: undefined as never, woken: [], written: [], lines: [], readings: 0 };
  const names = ["a11y-worker-2", "a11y-worker-3", "a11y-worker-4"];
  h.deps = {
    status: async () => options.readings[Math.min(h.readings++, options.readings.length - 1)] as SinceReading,
    targets: () => names.map((name) => ({ name, host: "192.0.2.9", mac: "aa:bb:cc:dd:ee:ff" })),
    wake: async (targets) => { h.woken.push(targets.map((t) => t.name)); return targets.map((t) => ({ ...t, state: "no-answer", packets: 1 })); },
    readPrevious: options.previous ?? (() => ({ missing: true })),
    jobs: options.jobs ?? (() => ({ endedAt: [] })),
    write: (r) => { h.written.push(r); },
    now: () => NOW,
    log: (line) => { h.lines.push(line); },
  };
  return h;
}

test("waking: only the unreachable boxes are woken, and none when no box is unreachable", async () => {
  const some = harness({ readings: [rows({ "a11y-worker-2": "unreachable", "a11y-worker-3": "ready", "a11y-worker-4": "unreachable" })] });
  assert.equal(await sweep(some.deps), 0);
  assert.deepEqual(some.woken, [["a11y-worker-2", "a11y-worker-4"]]);
  const quiet = harness({ readings: [rows({ "a11y-worker-2": "ready", "a11y-worker-3": "busy" })] });
  await sweep(quiet.deps);
  assert.deepEqual(quiet.woken, []);
  assert.equal(quiet.readings, 1, "nothing woken, so one reading is enough");
  assert.equal(quiet.written.length, 1);
});

test("which reading counts: the second, so a box that rose after the wake is not unreachable", async () => {
  const h = harness({ readings: [rows({ "a11y-worker-2": "unreachable" }), rows({ "a11y-worker-2": "ready" })] });
  await sweep(h.deps);
  assert.equal(h.readings, 2);
  assert.equal(h.written[0]?.boxes["a11y-worker-2"]?.unreachableSince, null);
  const stays = harness({ readings: [rows({ "a11y-worker-2": "unreachable" }), rows({ "a11y-worker-2": "unreachable" })] });
  await sweep(stays.deps);
  assert.equal(stays.written[0]?.boxes["a11y-worker-2"]?.unreachableSince, NOW.toISOString(), "negative control: still silent after the wake");
});

test("a reading in which no box answered is still written, and an overdue box is a line, not a failed unit", async () => {
  const previous: SinceRecord = { version: 1, sweptAt: ago(25), boxes: { "a11y-worker-2": { unreachableSince: ago(53), offBuildSince: null, offBuildFields: [] } } };
  const h = harness({ readings: [rows({ "a11y-worker-2": "unreachable" })], previous: () => ({ record: previous }) });
  assert.equal(await sweep(h.deps), 0);
  assert.equal(h.written[0]?.boxes["a11y-worker-2"]?.unreachableSince, ago(53));
  assert.ok(h.lines.some((line) => /^a11y-worker-2 {2}unreachable 53 h/.test(line)), h.lines.join("\n"));
});

test("not due: nothing is read, woken or written, and it says so", async () => {
  const h = harness({ readings: [rows({ "a11y-worker-2": "unreachable" })], previous: () => ({ record: record(ago(2)) }) });
  assert.equal(await sweep(h.deps), 0);
  assert.equal(h.readings, 0);
  assert.deepEqual(h.written, []);
  assert.deepEqual(h.lines, [`not due: last sweep ${ago(2)}, no fleet job ended since`]);
  const forced = harness({ readings: [rows({ "a11y-worker-2": "ready" })], previous: () => ({ record: record(ago(2)) }) });
  await sweep(forced.deps, { now: true });
  assert.equal(forced.written.length, 1, "--now forces a sweep");
});

test("a job that ended since the last sweep makes it due", async () => {
  const h = harness({ readings: [rows({ "a11y-worker-2": "ready" })], previous: () => ({ record: record(ago(2)) }), jobs: () => ({ endedAt: [ago(1)] }) });
  await sweep(h.deps);
  assert.equal(h.written.length, 1);
});

test("dry run: wakes nobody, writes nothing, and prints the record that would be written", async () => {
  const h = harness({ readings: [rows({ "a11y-worker-2": "unreachable", "a11y-worker-3": "ready" })] });
  assert.equal(await sweep(h.deps, { dryRun: true }), 0);
  assert.deepEqual(h.woken, []);
  assert.deepEqual(h.written, []);
  const printed = JSON.parse(h.lines.slice(1).join("\n")) as SinceRecord;
  assert.equal(printed.boxes["a11y-worker-2"]?.unreachableSince, NOW.toISOString());
});

test("an unreadable previous record: exit 2, nothing woken or written, the file untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-rec-"));
  try {
    const path = join(dir, "since.json");
    writeFileSync(path, "garbage");
    const h = harness({ readings: [rows({ "a11y-worker-2": "unreachable" })], previous: () => readSinceFile(path) });
    h.deps.write = (r) => writeSinceRecord(path, r);
    assert.equal(await sweep(h.deps), 2);
    assert.equal(readFileSync(path, "utf8"), "garbage");
    assert.deepEqual(h.woken, []);
    assert.equal("missing" in readSinceFile(join(dir, "none.json")), true, "negative control: no file is a first run, not a loss");
    writeFileSync(path, "");
    assert.ok("unreadable" in readSinceFile(path), "an existing empty file is corruption, not a first run");
    const emptied = harness({ readings: [rows({ "a11y-worker-2": "unreachable" })], previous: () => readSinceFile(path) });
    emptied.deps.write = (r) => writeSinceRecord(path, r);
    assert.equal(await sweep(emptied.deps), 2);
    assert.equal(readFileSync(path, "utf8"), "", "the empty file is left as it was");
    writeSinceRecord(path, record(ago(1)));
    assert.ok("record" in readSinceFile(path), "a written record reads back");
    assert.equal(existsSync(`${path}.${process.pid}.tmp`), false, "the temporary file was renamed away");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an inventory that cannot be read is an error the caller turns into exit 2", async () => {
  const h = harness({ readings: [rows({ "a11y-worker-2": "unreachable" })] });
  h.deps.targets = () => { throw new Error("inventory.yml is missing"); };
  await assert.rejects(sweep(h.deps), /inventory\.yml is missing/);
  assert.deepEqual(h.written, []);
});

test("the source holds no child_process, spawn, ssh, ansible or systemctl text", () => {
  const source = readFileSync(new URL("./fleet-sweep.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
  assert.doesNotMatch(source, /child_process|spawn|execFile|ansible|systemctl|\bssh\b/);
});

test("the running-play guard: no play and a clean status lets the sweep run; a play, a failed list or no answer skips it", () => {
  assert.equal(playGuard("list-units-exit:0\n").code, 0);
  const running = playGuard("a11y-fleet-deploy.service loaded active running a11y: deploy\nlist-units-exit:0\n");
  assert.equal(running.code, 1);
  assert.match(running.line, /a play is running \(a11y-fleet-deploy\.service/);
  assert.equal(playGuard("list-units-exit:1\n").code, 1, "the list failed: assume a play is running");
  assert.equal(playGuard("").code, 1, "no answer at all");
  assert.equal(playGuard("a11y-fleet-patch.service loaded active running x\n").code, 1, "a list with no status line is unreadable");
  assert.equal(playGuard("list-units-exit:0\nnoise\n").code, 1, "the status must be the last line");
});

test("A11-825: a silent parked box gets no wake and no overdue line; a silent unparked one beside it is woken", async () => {
  const h = harness({
    readings: [rows({ "a11y-worker-2": "unreachable", "a11y-worker-3": "unreachable" })],
    previous: () => ({ record: { version: 1, sweptAt: ago(1), boxes: {
      "a11y-worker-2": { unreachableSince: ago(48), offBuildSince: null, offBuildFields: [] },
      "a11y-worker-3": { unreachableSince: ago(48), offBuildSince: null, offBuildFields: [] },
    } } }),
  });
  const targets = h.deps.targets();
  h.deps.targets = () => targets.map((t) => (t.name === "a11y-worker-2" ? { ...t, parked: { since: "2026-12-22", reason: "no answer" } } : t));
  assert.equal(await sweep(h.deps, { now: true }), 0);
  assert.deepEqual(h.woken, [["a11y-worker-3"]]);
  assert.ok(h.lines.includes("not woken: a11y-worker-2  parked since 2026-12-22: no answer"), h.lines.join("\n"));
  assert.equal(h.lines.filter((line) => line.includes("a11y-worker-2")).length, 1, "no overdue line for the parked box");
  assert.ok(h.lines.some((line) => line.includes("a11y-worker-3") && !line.startsWith("not woken") && !line.includes("magic")));
  assert.equal(h.written[0]?.boxes["a11y-worker-2"]?.unreachableSince, ago(48), "the record keeps the true start");
});

test("A11-1218: the record keeps when the sweep's own wake of a box failed, and a dry run wakes and writes nothing", async () => {
  const silent = rows({ "a11y-worker-2": "unreachable", "a11y-worker-3": "ready" });
  const h = harness({ readings: [silent, silent] });
  await sweep(h.deps);
  assert.equal(h.written[0]?.boxes["a11y-worker-2"]?.wakeFailedAt, NOW.toISOString());
  assert.equal("wakeFailedAt" in h.written[0]!.boxes["a11y-worker-3"]!, false);
  const rose = harness({ readings: [silent, silent] });
  rose.deps.wake = async (targets) => targets.map((t) => ({ ...t, state: "woken", packets: 1 }));
  await sweep(rose.deps);
  assert.equal("wakeFailedAt" in rose.written[0]!.boxes["a11y-worker-2"]!, false, "a box that rose and was switched off again");
  const dry = harness({ readings: [silent] });
  await sweep(dry.deps, { dryRun: true });
  assert.deepEqual([dry.woken, dry.written], [[], []]);
});
