/** The freeze's day (A11-835): the hourly firings of one day against invented outcomes. Nothing here reads a clock, a file or a box. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { afterFiring, dayExitCode, dayLines, isExpectedPutBack, leftToFreeze, openDay, parseFreezeDay } from "./freeze-day.ts";
import type { Firing, FreezeDay, MissWhy } from "./freeze-day.ts";

const WORKING = ["a11y-worker-6", "a11y-worker-15"];
const [UP, OFF] = WORKING as [string, string];
const at = (time: string, day = "2026-12-23") => new Date(`${day}T${time}:00Z`);
const froze = (...frozen: string[]): Firing => ({ frozen, putBack: {}, unfrozen: {} });
const left = (box: string, why: MissWhy, reason = "why not"): Firing => ({ frozen: WORKING.filter((name) => name !== box), putBack: {}, unfrozen: { [box]: { why, reason } } });

/** One firing at `when`, over ten minutes, and its exit code. */
function fireAt(previous: FreezeDay | null, when: Date, firing: Firing, { working = WORKING, parked = [] as string[] } = {}) {
  const day = afterFiring(openDay(previous, { working, parked, at: when }), firing, { startedAt: when, endedAt: new Date(when.getTime() + 600_000) });
  return { day, exit: dayExitCode(day, working, when) };
}

test("A11-835: a box that is not reached is only named at 19:11, fails at 20:11, and the firing that freezes it is green again", () => {
  const evening = fireAt(null, at("19:11"), left(OFF, "not-reached"));
  assert.deepEqual([evening.exit, evening.day.unreachable, evening.day.missed], [0, [OFF], {}]);
  const verdict = fireAt(evening.day, at("20:11"), left(OFF, "not-reached", "no-answer"));
  assert.equal(verdict.exit, 1);
  assert.deepEqual(verdict.day.missed, { [OFF]: { why: "not-reached", reason: "no-answer", since: "2026-12-23T20:21:00.000Z" } });
  const later = fireAt(verdict.day, at("21:11"), froze(OFF));
  assert.deepEqual([later.exit, later.day.missed, later.day.unreachable, later.day.frozen], [0, {}, [], [UP, OFF]]);
});

for (const why of ["never-free", "no-verdict"] as const) {
  test(`A11-835: a box that was ${why} waits for the end of the day too`, () => {
    assert.equal(fireAt(null, at("05:11"), left(OFF, why)).exit, 0);
    const verdict = fireAt(null, at("23:11"), left(OFF, why));
    assert.deepEqual([verdict.exit, verdict.day.missed[OFF]?.why], [1, why]);
  });
}

test("A11-835: a lever that did not hold fails at 05:11, and until the box is frozen, though the next try finds it off", () => {
  const first = fireAt(null, at("05:11"), left(OFF, "not-held"));
  assert.deepEqual([first.exit, first.day.failed], [1, [OFF]]);
  const off = fireAt(first.day, at("06:11"), left(OFF, "not-reached"));
  assert.deepEqual([off.exit, off.day.missed[OFF]?.why, off.day.missed[OFF]?.since], [1, "not-held", first.day.missed[OFF]?.since]);
  const held = fireAt(off.day, at("07:11"), froze(OFF));
  assert.deepEqual([held.exit, held.day.missed], [0, {}]);
});

test("A11-835: a missed box outlives midnight with its first time, does not fail the next morning, and goes only when it is frozen", () => {
  const verdict = fireAt(null, at("23:11"), left(OFF, "not-reached"));
  const morning = fireAt(verdict.day, at("04:11", "2026-12-24"), left(OFF, "not-reached"));
  assert.deepEqual([morning.day.day, morning.exit], ["2026-12-24", 0]);
  assert.deepEqual(morning.day.missed, verdict.day.missed);
  assert.deepEqual(fireAt(morning.day, at("05:11", "2026-12-24"), froze(OFF)).day.missed, {});
});

test("A11-835: a day with no firing after 20:00 still misses the box it left, from the next day's first firing", () => {
  const last = fireAt(null, at("18:11"), left(OFF, "never-free", "fleet-jobs:fj-1"));
  assert.deepEqual(last.day.missed, {});
  const next = openDay(last.day, { working: WORKING, parked: [], at: at("04:11", "2026-12-24") });
  assert.deepEqual(next.missed, { [OFF]: { why: "never-free", reason: "fleet-jobs:fj-1", since: last.day.checkedAt } });
  assert.deepEqual([next.leased, next.frozen], [{}, []]);
});

test("A11-835: the first firing of a day may be at 07:11, and later ones keep its time and the boxes it froze", () => {
  const first = fireAt(null, at("07:11"), left(OFF, "not-reached"));
  assert.equal(first.day.startedAt, at("07:11").toISOString());
  const second = openDay(first.day, { working: WORKING, parked: [], at: at("08:11") });
  assert.equal(second.startedAt, at("07:11").toISOString());
  assert.deepEqual(leftToFreeze(second, WORKING), [OFF]);
});

test("A11-835: a box that is parked, or gone from the inventory, is owed nothing", () => {
  const missed = fireAt(null, at("20:11"), left(OFF, "not-held"));
  for (const parked of [[OFF], []]) {
    const { day, exit } = fireAt(missed.day, at("21:11"), froze(), { working: [UP], parked });
    assert.deepEqual([exit, day.missed, day.failed, day.parked], [0, {}, [], parked]);
  }
});

const PCA = "\\Microsoft\\Windows\\Application Experience\\PcaPatchDbTask disabled";
test("A11-835: put-backs are counted per lever by day and box, once a day, across days, and never fail a firing", () => {
  const putBack = (boxes: string[], levers: string[]): Firing => ({ ...froze(...boxes), putBack: Object.fromEntries(boxes.map((box) => [box, levers])) });
  const one = fireAt(null, at("04:11"), putBack(WORKING, [PCA]));
  assert.equal(one.exit, 0);
  const again = fireAt(one.day, at("05:11"), putBack([UP], [PCA]));
  const two = fireAt(again.day, at("20:11", "2026-12-24"), { ...froze(...WORKING), putBack: { [UP]: [PCA, "NoAutoUpdate=1"] } });
  assert.equal(two.exit, 0);
  assert.deepEqual(two.day.putBackTally.since, "2026-12-23");
  assert.deepEqual(two.day.putBackTally.levers[PCA], { days: 2, lastDay: "2026-12-24", boxes: { [UP]: { days: 2, lastDay: "2026-12-24" }, [OFF]: { days: 1, lastDay: "2026-12-23" } } });
  const lines = dayLines(two.day, WORKING).join("\n");
  assert.match(lines, /put back today, expected: .*PcaPatchDbTask disabled \(2 day\(s\) since 2026-12-23: a11y-worker-6 2, a11y-worker-15 1\)/);
  assert.match(lines, /put back today, not on the expected list: NoAutoUpdate=1 /);
});

test("A11-835: the expected put-backs are the two of the ticket, however the freeze had to word them", () => {
  for (const lever of [PCA, "wuauserv Start=4", "wuauserv stopped", "as TrustedInstaller: Set-Service -Name 'wuauserv' -StartupType Disabled"]) assert.ok(isExpectedPutBack(lever), lever);
  for (const lever of ["UsoSvc Start=4", "WaaSMedicSvc Start=4", "Copilot app removed: x"]) assert.ok(!isExpectedPutBack(lever), lever);
});

test("A11-835: a day survives its file, and text that is not one, or that lost a missed box, is not a day", () => {
  const { day } = fireAt(null, at("20:11"), { ...left(OFF, "never-free"), putBack: { [UP]: [PCA] } });
  const written = JSON.stringify(day);
  assert.deepEqual(parseFreezeDay(written), day);
  for (const damaged of ["", "[]", "{not json", "{}", written.replace('"never-free"', '"asleep"'), written.replace(/"checkedAt":"[^"]*"/, '"checkedAt":"soon"')]) assert.equal(parseFreezeDay(damaged), null, damaged);
});
