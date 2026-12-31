/** THE BOX WATCH (A11-1061), fed `/health` answers in a row. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceBoxWatch, healthOf, MAX_ERRORS_PER_BOX, parseBoxWatch, recordBoxAnswers, SILENT_AFTER_MS, TICK_GAP_MS } from "./box-watch.ts";
import type { BoxAnswer, BoxWatch } from "./box-watch.ts";
import { BOX_KINDS } from "./kinds.ts";

const MINUTE = 60_000;
const T0 = 100 * MINUTE;

const body = (over: { captures?: number; failures?: number; recoveries?: number; uptimeMinutes?: number; memoryOk?: boolean; recentErrors?: unknown } = {}) => {
  const { captures = 5, failures = 1, recoveries = 1, uptimeMinutes = 30, memoryOk = true, recentErrors } = over;
  return { vitals: { captures, failures, recoveries, uptimeMinutes }, readiness: { checks: { freeMemory: { ok: memoryOk } } }, ...(recentErrors === undefined ? {} : { recentErrors }) };
};
const answer = (json: unknown, over: Partial<BoxAnswer> = {}): BoxAnswer => ({ name: "b", answered: true, expectedOn: true, health: healthOf(json), ...over });
const silent = (over: Partial<BoxAnswer> = {}): BoxAnswer => ({ name: "b", answered: false, expectedOn: true, ...over });

/** The watch after each answer, one minute apart. */
function fed(answers: BoxAnswer[]): BoxWatch {
  return answers.reduce<BoxWatch | null>((watch, next, i) => advanceBoxWatch(watch, [next], T0 + i * MINUTE), null)!;
}
const kinds = (watch: BoxWatch): string[] => watch.boxes.b!.errors.map((e) => e.kind);

test("counts that go down while the box stayed up are a restarted capture server, told once", () => {
  const watch = fed([answer(body()), answer(body({ captures: 0, failures: 0, recoveries: 0, uptimeMinutes: 31 })), answer(body({ captures: 0, failures: 0, recoveries: 0, uptimeMinutes: 32 }))]);
  assert.deepEqual(kinds(watch), ["capture-server-restarted"]);
  for (const down of [{ captures: 4 }, { failures: 0 }, { recoveries: 0 }]) {
    assert.deepEqual(kinds(fed([answer(body()), answer(body({ ...down, uptimeMinutes: 31 }))])), ["capture-server-restarted"], JSON.stringify(down));
  }
});

test("counts that start again because the box was booted again are no error", () => {
  assert.deepEqual(kinds(fed([answer(body()), silent({ expectedOn: false }), answer(body({ captures: 0, failures: 0, recoveries: 0, uptimeMinutes: 1 }))])), []);
});

test("recoveries that go up are a restarted reader", () => {
  assert.deepEqual(kinds(fed([answer(body()), answer(body({ captures: 6, recoveries: 2, uptimeMinutes: 31 })), answer(body({ captures: 7, recoveries: 2, uptimeMinutes: 32 }))])), ["reader-restarted"]);
});

test("memory that goes low is told when it goes, not while it stays", () => {
  const at = (i: number, memoryOk: boolean) => answer(body({ memoryOk, uptimeMinutes: 30 + i }));
  assert.deepEqual(kinds(fed([at(0, false), at(1, false), at(2, true), at(3, false)])), ["memory-low", "memory-low"]);
  assert.deepEqual(kinds(fed([at(0, false), answer({}, { health: undefined }), at(2, false)])), ["memory-low"], "an answer that does not say leaves it as it was");
});

test("a box silent for 10 minutes while it should be on is unreachable, once for each time it goes silent", () => {
  const minutes = SILENT_AFTER_MS / MINUTE;
  const quiet = Array.from({ length: minutes + 3 }, () => silent());
  assert.deepEqual(kinds(fed([answer(body()), ...quiet.slice(0, minutes - 1)])), [], "nine minutes");
  assert.deepEqual(kinds(fed([answer(body()), ...quiet])), ["box-unreachable"]);
  assert.deepEqual(kinds(fed([answer(body()), ...quiet, answer(body()), ...quiet])), ["box-unreachable", "box-unreachable"]);
});

test("a box the power-off switched off is not counted as silent, and its silence starts when it should be on again", () => {
  const off = Array.from({ length: 20 }, () => silent({ expectedOn: false }));
  assert.deepEqual(kinds(fed([answer(body()), ...off])), []);
  assert.deepEqual(kinds(fed([answer(body()), ...off, silent()])), [], "it was asked for a minute ago");
  const watch = fed([answer(body()), ...off]);
  assert.equal(watch.boxes.b!.quietSince, T0 + 20 * MINUTE);
});

test("a box's own errors are taken once by their id; an entry of the wrong shape is dropped", () => {
  const good = { id: "7", at: "2026-12-27T10:00:00Z", kind: "disk-low", reader: "own" };
  const bad = [null, "x", { ...good, id: "" }, { ...good, id: "a b" }, { ...good, id: "8", at: "soon" }, { ...good, id: "9", kind: "https://secret.example" }];
  const own = answer(body({ recentErrors: [good, ...bad, { ...good, id: "10", reader: "somebody" }] }));
  const watch = fed([own, own]);
  assert.deepEqual(watch.boxes.b!.errors.map((e) => [e.id, e.kind, e.reader]), [["box:b:7", "disk-low", "own"], ["box:b:10", "disk-low", "none"]]);
  for (const recentErrors of [undefined, "x", {}]) assert.deepEqual(kinds(fed([answer(body({ recentErrors }))])), []);
});

test("a box keeps at most its newest errors, and the file reads back", () => {
  const recentErrors = Array.from({ length: MAX_ERRORS_PER_BOX + 5 }, (_, i) => ({ id: `${i}`, at: "2026-12-27T10:00:00Z", kind: "disk-low" }));
  const path = join(mkdtempSync(join(tmpdir(), "box-watch-")), "watch.json");
  writeFileSync(path, "not json");
  recordBoxAnswers([answer(body({ recentErrors }))], { path, now: T0 });
  const read = parseBoxWatch(readFileSync(path, "utf8"))!;
  assert.equal(read.boxes.b!.errors.length, MAX_ERRORS_PER_BOX);
  assert.equal(read.boxes.b!.errors[0]!.id, "box:b:5");
  for (const text of ["", "[]", '{"version":2,"at":1,"boxes":{}}', '{"version":1,"boxes":{}}', '{"version":1,"at":1,"boxes":{"b":{}}}']) assert.equal(parseBoxWatch(text), null, text);
});

test("a pause between ticks longer than the gap says nothing of any box", () => {
  const first = advanceBoxWatch(null, [answer(body())], T0);
  const after = advanceBoxWatch(first, [silent()], T0 + SILENT_AFTER_MS + 1);
  assert.deepEqual([after.boxes.b!.errors, after.boxes.b!.quietSince], [[], T0 + SILENT_AFTER_MS + 1]);
  assert.equal(advanceBoxWatch(first, [silent()], T0 + TICK_GAP_MS).boxes.b!.quietSince, T0, "a shorter one is silence like any other");
});

test("the worker's own sample answer is taken whole: the same file is its fixture (screenreader-worker src/fixtures/recent-errors.json)", () => {
  const recentErrors = JSON.parse(readFileSync(join(import.meta.dirname, "worker-recent-errors.json"), "utf8")) as { id: string; at: string; kind: string; reader: string }[];
  const watch = fed([answer(body({ recentErrors }))]);
  assert.deepEqual(watch.boxes.b!.errors, recentErrors.map(({ id, at, ...rest }) => ({ id: `box:b:${id}`, at: Date.parse(at), ...rest })));
  assert.deepEqual(recentErrors.map((error) => error.kind), [...BOX_KINDS], "one of each kind a box tells");
});

test("A11-1151: a crashed browser keeps its exit code and moment in their shapes only, and no other kind does", () => {
  const taken = (over: object) => {
    const entry = { id: "1", at: "2026-12-27T10:00:00Z", kind: "browser-crashed", reader: "none", ...over };
    const [error] = fed([answer(body({ recentErrors: [entry] }))]).boxes.b!.errors;
    return Object.fromEntries(Object.entries(error!).filter(([name]) => !["id", "at", "reader"].includes(name)));
  };
  const crashed = { kind: "browser-crashed" };
  for (const during of ["capture", "closing", "waiting"]) assert.deepEqual(taken({ exitCode: "0xc0000005", during }), { ...crashed, exitCode: "0xc0000005", during });
  assert.deepEqual(taken({ exitCode: null, during: "capture" }), { ...crashed, exitCode: null, during: "capture" });
  assert.deepEqual(taken({}), crashed, "an older worker says neither");
  for (const exitCode of ["it crashed", "https://secret.example", "0xC0000005", "0xc0000005 https://secret.example", "see 0xc0000005", "0xc000005", 5, ["0xc0000005"]]) {
    assert.deepEqual(taken({ exitCode, during: "capture" }), { ...crashed, during: "capture" }, String(exitCode));
  }
  for (const during of ["https://secret.example", "Capture", "", 1, null]) assert.deepEqual(taken({ exitCode: null, during }), { ...crashed, exitCode: null }, String(during));
  assert.deepEqual(taken({ kind: "disk-low", exitCode: "0xc0000005", during: "capture" }), { kind: "disk-low" });
});

test("A11-1183: a crashed browser keeps what its dump said, each value in its shape only, and no other kind does", () => {
  const taken = (over: object) => {
    const entry = { id: "1", at: "2026-12-27T10:00:00Z", kind: "browser-crashed", reader: "none", ...over };
    const [error] = fed([answer(body({ recentErrors: [entry] }))]).boxes.b!.errors;
    return Object.fromEntries(Object.entries(error!).filter(([name]) => !["id", "at", "reader", "kind"].includes(name)));
  };
  const read = { dump: "read", exceptionCode: "0xc0000005", module: "msedge.dll", moduleVersion: "155.0.1.2", offset: "0x1a2b" };
  assert.deepEqual(taken(read), read);
  const nothing = { dump: "none", exceptionCode: null, module: null, moduleVersion: null, offset: null };
  assert.deepEqual(taken(nothing), nothing);
  assert.deepEqual(taken({ dump: "unreadable" }), { dump: "unreadable" });
  const wrong: Record<string, unknown[]> = {
    dump: ["yes", "Read", null, 1],
    exceptionCode: ["0xC0000005", "c0000005", "0xc000005", "see 0xc0000005", 5],
    module: ["C:\\Users\\a\\msedge.dll", "https://secret.example", "a b.dll", "", "x".repeat(65), 7, ["msedge.dll"]],
    moduleVersion: ["155.0 beta", "v1", "", "1".repeat(41), 155],
    offset: ["1a2b", "0x1A2B", "0x", `0x${"1".repeat(17)}`, 6699],
  };
  for (const [name, values] of Object.entries(wrong)) {
    for (const value of values) {
      const kept = Object.fromEntries(Object.entries(read).filter(([other]) => other !== name));
      assert.deepEqual(taken({ ...read, [name]: value }), kept, `${name}=${JSON.stringify(value)}`);
    }
  }
  assert.deepEqual(taken({ kind: "edge-frozen", ...read }), {});
});

test("A11-1161: a frozen browser keeps when it froze on this machine's clock, and no exit code or moment", () => {
  const asked = { sentAt: T0 - 3_000, receivedAt: T0 };
  const frozen = { id: "1", at: new Date(T0 + 13_000).toISOString(), kind: "edge-frozen", reader: "own", exitCode: "0xc0000005", during: "waiting" };
  const answered = { ...body({ recentErrors: [frozen] }), environment: { measuredAt: new Date(T0 + 13_000).toISOString() } };
  const [error] = fed([answer(answered, { health: healthOf(answered, asked) })]).boxes.b!.errors;
  assert.deepEqual(error, { id: "box:b:1", at: T0 + 13_000, kind: "edge-frozen", reader: "own", here: { from: T0 - 8_000, to: T0 } });
});

test("A11-1151: a crash is put on this machine's clock from the box's own time in the answer", () => {
  const asked = { sentAt: T0 - 3_000, receivedAt: T0 };
  const crash = { id: "1", at: new Date(T0 + 13_000).toISOString(), kind: "browser-crashed" };
  const taken = (environment: unknown, when: typeof asked | undefined = asked) =>
    fed([answer({ ...body({ recentErrors: [crash] }), environment }, { health: healthOf({ ...body({ recentErrors: [crash] }), environment }, when) })]).boxes.b!.errors[0]!.here;
  // The box wrote its time 13 s ahead, at some moment from 5 s before the question to the answer: it is 13 s to 21 s ahead.
  assert.deepEqual(taken({ measuredAt: new Date(T0 + 13_000).toISOString() }), { from: T0 - 8_000, to: T0 });
  for (const environment of [undefined, {}, { measuredAt: 5 }, { measuredAt: "soon" }]) assert.equal(taken(environment), undefined, JSON.stringify(environment));
  assert.equal(fed([answer({ ...body({ recentErrors: [crash] }), environment: { measuredAt: crash.at } })]).boxes.b!.errors[0]!.here, undefined, "nobody said when it was asked");
  const disk = { ...crash, kind: "disk-low" };
  const environment = { measuredAt: crash.at };
  assert.equal(fed([answer({}, { health: healthOf({ recentErrors: [disk], environment }, asked) })]).boxes.b!.errors[0]!.here, undefined, "only a crash is matched by it");
  assert.equal(healthOf({ environment }, asked), undefined, "the clock alone is nothing to keep");
  assert.equal(healthOf({ recentErrors: [], environment }, asked), undefined, "nor is an empty list of errors");
});

test("A11-1095: a low-memory error names the largest program of a recent sample, and only an image name", () => {
  const low = (browserMemory: object) => ({ readiness: { checks: { freeMemory: { ok: false } }, browserMemory } });
  const told = (browserMemory: object) => fed([answer(low(browserMemory))]).boxes.b!.errors.map(({ kind, process, processMb }) => ({ kind, process, processMb }));
  const sample = (over: object = {}, checkedMsAgo: unknown = 60_000) => ({ checkedMsAgo, largestProgram: { name: "msedge.exe", mb: 1345, ...over } });
  assert.deepEqual(told(sample()), [{ kind: "memory-low", process: "msedge.exe", processMb: 1345 }]);
  assert.deepEqual(told(sample({ name: "x".repeat(40) }))[0]!.process, "x".repeat(40));
  const unnamed = [{ kind: "memory-low", process: undefined, processMb: undefined }];
  for (const browserMemory of [sample({}, 60_001), sample({}, null), {}, { checkedMsAgo: 0, largestProgram: null }, sample({ name: "x".repeat(41) }),
    sample({ name: "Memory Compression" }), sample({ name: "https://secret.example" }), sample({ name: 7 }), sample({ mb: "lots" })]) {
    assert.deepEqual(told(browserMemory), unnamed, JSON.stringify(browserMemory));
  }
});

test("A11-1095: only a low-memory error carries a program", () => {
  const readiness = { browserMemory: { checkedMsAgo: 0, largestProgram: { name: "msedge.exe", mb: 9 } } };
  const watch = fed([answer({ ...body(), readiness }), answer({ ...body({ recoveries: 2, uptimeMinutes: 31 }), readiness })]);
  assert.deepEqual(watch.boxes.b!.errors.map((e) => [e.kind, "process" in e]), [["reader-restarted", false]]);
});

test("A11-1095: free memory is what the last answer said, and nothing when it did not say", () => {
  const free = (mb: unknown) => answer({ vitals: { freeMemoryMb: mb } });
  assert.equal(fed([free(4096)]).boxes.b!.freeMemoryMb, 4096);
  assert.equal(fed([free(4096), free("4096")]).boxes.b!.freeMemoryMb, null);
  assert.equal(fed([free(4096), answer(body())]).boxes.b!.freeMemoryMb, null);
  assert.equal(fed([free(4096), silent()]).boxes.b!.freeMemoryMb, 4096, "a silent tick keeps the record; its age is what drops the figure");
});

test("A11-1095: an error the watch finds has the tick's time", () => {
  const watch = fed([answer(body()), answer(body({ recoveries: 2, memoryOk: false, uptimeMinutes: 31 }))]);
  assert.deepEqual(watch.boxes.b!.errors.map((e) => [e.kind, e.at, e.id]),
    [["reader-restarted", T0 + MINUTE, `box:b:reader-restarted:${T0 + MINUTE}`], ["memory-low", T0 + MINUTE, `box:b:memory-low:${T0 + MINUTE}`]]);
});
