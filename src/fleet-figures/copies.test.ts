/**
 * HOW FAR BEHIND `main` EACH COPY OF CONTROL IS, AND WHY (A11-1068, decision 15): the figures from a state file, through the control machine's `figures` and this
 * host's sender, and the panel that shows them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { readCheckedState } from "../checkout-follow/state.ts";
import type { FollowState } from "../checkout-follow/state.ts";
import { remote } from "../fleet-jobs/remote.ts";
import { COPY_WAITS, UPDATER_SILENT_MS, copyFigures } from "./figures.ts";
import type { Sample } from "./figures.ts";
import { fleet, MINUTE } from "./fleet.fixture.ts";
import { print } from "./push.ts";
import { readInputs } from "./read.ts";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const state = (over: Partial<FollowState> = {}): FollowState =>
  ({ copy: "fleet-jobs", head: "abc1234", target: "def5678", behindSince: null, failure: null, unfinishedPlayFrom: null, waiting: null, moving: false, checkedAt: ago(MINUTE), ...over });
const failure = (step: "fetch" | "play" | "plays") => ({ since: ago(MINUTE), at: ago(MINUTE), step, reason: "secret message abc1234", commit: "def5678" });
const behind = { behindSince: ago(42 * MINUTE + 59_000) };

const minutesOf = (samples: Sample[]): number | undefined => samples.find((s) => s.name === "a11y_fleet_copy_behind_minutes")?.value;
const reasonOf = (samples: Sample[]): string[] => samples.filter((s) => s.name === "a11y_fleet_copy_waits" && s.value === 1).map((s) => s.labels.reason!);
const figuresOf = (over: Partial<FollowState>): Sample[] => copyFigures("fleet-jobs", state(over), NOW);
const told = (over: Partial<FollowState>): [number | undefined, string[]] => [minutesOf(figuresOf(over)), reasonOf(figuresOf(over))];

test("a copy on main is 0 minutes behind; one behind it, whole minutes since the oldest commit it lacks", () => {
  assert.deepEqual(told({}), [0, ["none"]]);
  assert.deepEqual(told(behind), [42, ["next-check"]]);
  assert.deepEqual(told({ behindSince: ago(-MINUTE) }), [0, ["next-check"]], "a clock ahead of this one is not a negative age");
  assert.deepEqual(copyFigures("fleet-jobs", null, NOW), [], "no state, no figure");
});

test("each reason comes from the state that gives it, and every other one is sent as 0", () => {
  assert.deepEqual(told({ ...behind, waiting: "play-running" }), [42, ["play-running"]]);
  assert.deepEqual(told({ ...behind, waiting: "jobs-running" }), [42, ["jobs-running"]]);
  assert.deepEqual(told({ ...behind, moving: true }), [42, ["moving"]]);
  assert.deepEqual(told({ ...behind, moving: true, failure: failure("play") }), [42, ["moving"]], "a new try is under way, whatever the last one did");
  assert.deepEqual(told({ ...behind, waiting: "jobs-running", failure: failure("play") }), [42, ["jobs-running"]], "what holds now, not the earlier failure");
  assert.deepEqual(told({ ...behind, failure: failure("play") }), [42, ["failed-play"]]);
  assert.deepEqual(told({ ...behind, moving: true, checkedAt: ago(UPDATER_SILENT_MS + 1) }), [42, ["updater-silent"]]);
  assert.deepEqual(told({ checkedAt: ago(30 * MINUTE) }), [0, ["none"]], "30 minutes without a check is not yet silent");
  assert.deepEqual(told({ checkedAt: ago(30 * MINUTE + 1) }), [undefined, ["updater-silent"]]);
  assert.equal(UPDATER_SILENT_MS, 30 * MINUTE);
  const waits = figuresOf({}).filter((s) => s.name === "a11y_fleet_copy_waits");
  assert.deepEqual(waits.map((s) => s.labels.reason), [...COPY_WAITS]);
  assert.deepEqual(COPY_WAITS.filter((w) => w.startsWith("failed-")), ["failed-plays", "failed-fetch", "failed-fast-forward", "failed-install", "failed-move", "failed-swap", "failed-play"]);
});

test("a copy last seen on main has no minutes while nothing can have asked since, because 0 would say it is up to date", () => {
  assert.deepEqual(told({ checkedAt: ago(UPDATER_SILENT_MS + 1) }), [undefined, ["updater-silent"]]);
  assert.deepEqual(told({ failure: failure("fetch") }), [undefined, ["failed-fetch"]]);
  assert.deepEqual(told({ failure: failure("plays") }), [undefined, ["failed-plays"]]);
  assert.deepEqual(told({ head: null, target: null }), [undefined, ["none"]], "git could not say where it is");
  assert.deepEqual(told({ waiting: "play-running", mainUnseen: true }), [undefined, ["play-running"]], "the fetch under the play failed");
  assert.deepEqual(told({ failure: failure("play") }), [0, ["failed-play"]], "a failure after the fetch leaves what was seen");
});

test("no label holds a message or a commit", () => {
  const labels = figuresOf({ ...behind, failure: failure("play") }).flatMap((s) => Object.values(s.labels));
  assert.deepEqual([...new Set(labels)].sort(), ["fleet-jobs", ...COPY_WAITS].sort());
});

test("a state file from before this has no `waiting` and reads as null; one that is not a state at all gives no figure", () => {
  const f = fleet(NOW);
  // JSON leaves an undefined field out, as a file from before has none of the three.
  const old = { ...state(behind), waiting: undefined, moving: undefined };
  f.json(f.copyStates.jobs, old);
  assert.deepEqual(reasonOf(copyFigures("fleet-jobs", readCheckedState(f.copyStates.jobs), NOW)), ["next-check"]);
  for (const text of ["{", "null", "{}", JSON.stringify({ ...old, checkedAt: "yesterday" }), JSON.stringify({ ...old, failure: undefined }),
    JSON.stringify({ ...old, checkedAt: 2026 }), JSON.stringify({ ...old, failure: { ...failure("play"), step: 7 } }),
    JSON.stringify({ ...old, failure: { ...failure("play"), since: "once" } }),
    JSON.stringify({ ...old, failure: { ...failure("play"), step: "arbitrary" } }), JSON.stringify({ ...old, waiting: "arbitrary" })]) {
    writeFileSync(f.copyStates.jobs, text);
    assert.equal(readCheckedState(f.copyStates.jobs), null, text);
  }
});

test("`figures` on the control machine gives both its copies, and one that cannot be read gives none and says so", () => {
  const f = fleet(NOW);
  const figures = (): Sample[] => {
    const answer = remote(["figures"], { store: f.store, ledger: f.ledger, now: () => f.now, fleetRecords: (_now, since) => readInputs(f.options({ since })) });
    assert.equal(answer.code, 0, answer.stderr);
    return (JSON.parse(answer.stdout) as { samples: Sample[] }).samples;
  };
  const copies = (samples: Sample[]) => samples.filter((s) => s.name === "a11y_fleet_copy_behind_minutes").map((s) => `${s.labels.copy}=${s.value}`);
  const read = (samples: Sample[]) => samples.find((s) => s.name === "a11y_fleet_source_read" && s.labels.source === "copies")?.value;
  assert.deepEqual([copies(figures()), read(figures())], [["control=0", "fleet-jobs=0"], 1]);
  f.json(f.copyStates.control, state({ copy: "control", ...behind }));
  f.json(f.copyStates.jobs, state(behind));
  assert.deepEqual(copies(figures()), ["control=42", "fleet-jobs=42"], "counted to the time of the reading");
  f.json(f.copyStates.jobs, state());
  rmSync(f.copyStates.control);
  assert.deepEqual([copies(figures()), read(figures())], [["fleet-jobs=0"], 0]);
  rmSync(f.copyStates.jobs);
  f.json(f.copyStates.control, state({ copy: "control" }));
  assert.deepEqual([copies(figures()), read(figures())], [["control=0"], 0]);
});

test("the sender adds this host's own `fleet` command, when the control machine does not answer too", async () => {
  const f = fleet(NOW);
  f.json(f.copyStates.control, state({ copy: "fleet-cli", ...behind }));
  const said: string[] = [];
  await print({ metrics: () => null, outboxPath: "/unused", recordPath: "/unused", cliStatePath: f.copyStates.control, now: () => NOW, log: (line) => said.push(line),
    transport: () => ({ file: process.execPath, args: ["-e", "process.exit(1)"] }) });
  assert.ok(said.includes('a11y_fleet_copy_behind_minutes{copy="fleet-cli"} 42'), said.join("\n"));
  assert.ok(said.includes('a11y_fleet_copy_waits{copy="fleet-cli",reason="next-check"} 1'));
});

type Panel = { title: string; targets: { expr: string }[]; fieldConfig: { defaults: { unit: string; noValue: string; mappings: unknown; thresholds: { steps: unknown } } } };

test("the dashboard shows one tile per copy with its minutes and reason, red at 30, and `No data` for a copy with no figure", () => {
  const dashboard = JSON.parse(readFileSync(new URL("../../grafana/the-boxes.json", import.meta.url), "utf8")) as { panels: Panel[] };
  const panel = dashboard.panels.find((p) => p.title === "How far each copy of control is behind main (red after 30 minutes)")!;
  assert.deepEqual(panel.targets.map((t) => /copy="([a-z-]+)"/.exec(t.expr)![1]), ["control", "fleet-jobs", "fleet-cli"]);
  for (const { expr } of panel.targets) {
    assert.match(expr, /a11y_fleet_copy_behind_minutes\{[^}]*\}\[5m\]\) \* on\(copy\) group_left\(reason\) \(last_over_time\(a11y_fleet_copy_waits/);
    assert.match(expr, /or on\(copy\) label_set\(-1, "copy", "[a-z-]+"\)$/, "a copy with no figure still has a tile");
  }
  const { unit, noValue, mappings, thresholds } = panel.fieldConfig.defaults;
  assert.deepEqual([unit, noValue, thresholds.steps], ["m", "No data", [{ color: "green", value: null }, { color: "red", value: 30 }]]);
  assert.deepEqual(mappings, [{ type: "value", options: { "-1": { text: "No data", color: "text" } } }]);
});
