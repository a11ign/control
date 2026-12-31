/**
 * THE FIGURES AND THE ERRORS FROM A KNOWN SET OF LEASES AND JOBS (A11-1061): read by the real reader, out of a real ledger and job store, through the remote
 * half's own two commands.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { remote } from "../fleet-jobs/remote.ts";
import { HEARTBEAT_STALE_MS } from "../fleet-jobs/view.ts";
import { DEFAULT_STATE_PATH } from "../fleet-auto-off.ts";
import { DEFAULT_PROOF_PATH } from "../fleet-wake.ts";
import { AUTO_OFF_STATE_FILE, WAKE_PROOF_FILE } from "../fleet-asleep/records.ts";
import { SINCE_RECORD_PATH } from "../fleet-since.ts";
import { SERVICE_STALE_MS } from "./figures.ts";
import type { Sample } from "./figures.ts";
import type { ErrorLine } from "./errors.ts";
import { SINCE_RECORD, WATCH_STALE_MS, readInputs, readPlayFailures } from "./read.ts";
import type { ReadOptions } from "./read.ts";
import { fleet, jobId, MINUTE, PRIVATE } from "./fleet.fixture.ts";

const BOXES = ["cap", "held", "freeze", "shared", "parked", "gone", "off", "swept", "idle"];
const inventory = () => BOXES.map((name) => ({ name, parked: name === "parked" ? { reason: PRIVATE[2] } : undefined, url: PRIVATE[3] }));

const quiet = (now: number, ago: number, over: object = {}) => ({ answeredAt: now - ago, quietSince: now - ago, silentSaid: false, counts: null, bootAt: null, memoryLow: false, errors: [], ...over });

function known(at = Date.now()) {
  const f = fleet(at);
  const { now, iso, ledger } = f;
  ledger.tryTake({ id: "j1", holder: "fleet-jobs:j1", kind: "capture", boxes: ["cap", "held"], label: PRIVATE[4] });
  ledger.tryTake({ id: "m", holder: "fleet-freeze:x", kind: "maintain", boxes: ["freeze"], label: "freeze" });
  ledger.tryTake({ id: "r", holder: "fleet-drift:x", kind: "read", boxes: ["shared"], label: "drift" });
  const ran = (box: string, status: "done" | "failed", endedAgo: number, seconds: number) => ({ box, status, startedAt: iso(endedAgo + seconds * 1000), finishedAt: iso(endedAgo) });
  // Running: a capture on `cap`, captures that name no reader (so our own NVDA read them) on both sides of the hour.
  const running = f.job(1, { captures: [
    { box: "cap", status: "dispatched", startedAt: iso(MINUTE) },
    ran("cap", "done", 5 * MINUTE, 10), ran("cap", "done", 6 * MINUTE, 20), ran("cap", "done", 7 * MINUTE, 90), ran("cap", "done", 61 * MINUTE, 500),
    { ...ran("cap", "failed", 8 * MINUTE, 30), httpStatus: 500, error: PRIVATE[2] },
    { box: "cap", status: "skipped", finishedAt: iso(MINUTE) },
  ] });
  f.record(running, "5.json", { fault: "own-nvda-no-document", error: PRIVATE[2], speech: PRIVATE[1] });
  f.job(2, {}); // waiting
  f.job(3, {}); f.store.markCancelled(jobId(3), iso(0)); // cancelled while queued
  f.job(4, { request: { kind: "facts", version: 3 }, state: { version: 3 }, captures: [{ ...ran("idle", "done", MINUTE, 5) }, { box: "idle", status: "dispatched" }] });
  f.job(5, { request: { body: { screenReaderBackend: "guidepup" } }, state: { state: "done", finishedAt: iso(2 * MINUTE) }, captures: [ran("idle", "done", 2 * MINUTE, 40)] });
  f.runs("fleet-auto-off-state.json", { shutdownRequestedAt: { off: now - MINUTE } });
  f.runs("fleet-box-watch.json", { version: 1, at: now, boxes: {
    cap: quiet(now, 1000), held: quiet(now, 2000), freeze: quiet(now, 1000), shared: quiet(now, 1000), parked: quiet(now, 60 * MINUTE),
    gone: quiet(now, 11 * MINUTE), off: quiet(now, 0), swept: quiet(now, 40 * MINUTE, { quietSince: now }), idle: quiet(now, 9 * MINUTE),
  } });
  f.json(f.sinceRecord, { version: 1, sweptAt: iso(30 * MINUTE), boxes: { swept: { unreachableSince: iso(35 * MINUTE) }, parked: { unreachableSince: iso(35 * MINUTE) } } });
  return f;
}

const ask = <T>(f: ReturnType<typeof known>, argv: string[], over: Partial<ReadOptions> = {}): T => {
  const answer = remote(argv, { store: f.store, ledger: f.ledger, now: () => f.now, fleetRecords: (_now, since) => readInputs(f.options({ inventory, since, ...over })) });
  assert.equal(answer.code, 0, answer.stderr);
  return JSON.parse(answer.stdout) as T;
};
const figures = (f: ReturnType<typeof known>, over: Partial<ReadOptions> = {}) => ask<{ samples: Sample[] }>(f, ["figures"], over).samples;
const errors = (f: ReturnType<typeof known>, over: Partial<ReadOptions> = {}, since = f.iso(60 * MINUTE)) =>
  ask<{ errors: ErrorLine[]; unread: string[] }>(f, ["errors", "--since", since], over);
const lines = (samples: Sample[], name: string): string[] => samples.filter((s) => s.name === `a11y_fleet_${name}`)
  .map((s) => `${Object.values(s.labels).join(" ")}=${s.value}`);
const states = (samples: Sample[]) => Object.fromEntries(samples.filter((s) => s.name === "a11y_fleet_box_state" && s.value === 1).map((s) => [s.labels.box, s.labels.state]));

test("each box is in one state, the first that applies, and every state of every box is sent", () => {
  const f = known();
  const samples = figures(f);
  assert.deepEqual(states(samples), { cap: "capturing", held: "held", freeze: "held", shared: "idle", parked: "off_on_purpose", gone: "unreachable", off: "idle", swept: "unreachable", idle: "idle" });
  assert.equal(lines(samples, "box_state").length, BOXES.length * 6);
});

test("capturing plus held is the capture and maintain boxes of `fleet lease list`", () => {
  const f = known();
  const list = ask<{ leases: { kind: string; boxes: string[] }[] }>(f, ["lease-list"]);
  const booked = list.leases.filter((l) => l.kind !== "read").flatMap((l) => l.boxes).sort();
  const shown = Object.entries(states(figures(f))).filter(([, state]) => state === "capturing" || state === "held").map(([box]) => box).sort();
  assert.deepEqual(shown, booked);
});

test("silence is told only for a box that should be on: never a parked one or one the power-off switched off", () => {
  assert.deepEqual(lines(figures(known()), "box_silent_seconds"), ["cap=1", "held=2", "freeze=1", "shared=1", "gone=660", "swept=0", "idle=540"]);
});

test("jobs running and waiting, and the last hour's captures by reader: a facts job, a cancelled job and a skipped capture are none", () => {
  const samples = figures(known());
  assert.deepEqual(lines(samples, "jobs"), ["running=1", "waiting=1"]);
  assert.deepEqual(lines(samples, "captures_last_hour"), ["guidepup done=1", "guidepup failed=0", "own done=3", "own failed=1"]);
  assert.deepEqual(lines(samples, "capture_seconds_last_hour"), ["guidepup median=40", "guidepup p90=40", "own median=20", "own p90=90"]);
});

test("boxes idle while a job waits are counted, and 0 when none waits", () => {
  const f = known();
  assert.deepEqual(lines(figures(f), "idle_boxes_while_jobs_wait"), ["=3"]);
  f.job(7, { request: { kind: "facts", version: 3 } });
  assert.deepEqual(lines(figures(f), "jobs"), ["running=1", "waiting=1"], "a queued facts read is no job waiting for a box");
  f.store.markCancelled(jobId(2), f.iso(0));
  assert.deepEqual(lines(figures(f), "idle_boxes_while_jobs_wait"), ["=0"]);
});

test("the service is up only while its heartbeat is fresh, held to the service's own limit", () => {
  assert.equal(SERVICE_STALE_MS, HEARTBEAT_STALE_MS);
  const f = known();
  assert.deepEqual(lines(figures(f), "service_up"), ["=1"]);
  f.json(f.store.servicePath(), { heartbeatAt: f.iso(SERVICE_STALE_MS) });
  assert.deepEqual(lines(figures(f), "service_up"), ["=0"]);
});

test("a record that cannot be read gives no figure that needs it, says so, and everything else is sent", () => {
  const f = known();
  rmSync(join(f.dir, "control", "runs", "fleet-box-watch.json"));
  const noWatch = figures(f);
  assert.deepEqual(Object.keys(states(noWatch)).sort(), ["cap", "freeze", "held", "parked", "swept"].filter((b) => b !== "swept"), "no box is called idle or unreachable on a guess");
  assert.deepEqual(lines(noWatch, "box_silent_seconds"), []);
  assert.ok(lines(noWatch, "source_read").includes("box_watch=0") && lines(noWatch, "source_read").includes("ledger=1"));
  assert.ok(lines(noWatch, "jobs").length === 2);

  const noJobs = figures(known(), { storeDir: join(f.dir, "nowhere") });
  assert.deepEqual([lines(noJobs, "jobs"), lines(noJobs, "captures_last_hour"), lines(noJobs, "box_state")], [[], [], []]);
  const noInventory = figures(known(), { inventory: () => { throw new Error(PRIVATE[2]); } });
  assert.deepEqual(lines(noInventory, "box_state"), []);
  assert.ok(lines(noInventory, "source_read").includes("inventory=0"));
});

test("a job that ended long ago is not read; a queued one is, however old", () => {
  const f = known();
  const old = new Date(f.now - 3 * 24 * 3_600_000);
  for (const id of [jobId(1), jobId(5)]) utimesSync(join(f.store.jobDir(id), "state.json"), old, old);
  utimesSync(join(f.store.jobDir(jobId(2)), "request.json"), old, old);
  assert.deepEqual(lines(figures(f), "jobs"), ["running=0", "waiting=1"]);
});

test("each kind of error once, from a known record, with its box, job and reader", () => {
  const f = known();
  const { iso, now } = f;
  const at = (ago: number) => ({ startedAt: iso(ago + 1000), finishedAt: iso(ago) });
  const id = f.job(6, { request: { body: { screenReaderBackend: "own" } }, state: { dropped: [{ box: "gone", reason: PRIVATE[2] }] }, captures: [
    { box: "idle", status: "failed", httpStatus: 0, error: "idle: Request to http://192.0.2.77 did not finish within 600000 ms", ...at(9 * MINUTE) },
    { box: "idle", status: "failed", httpStatus: 0, error: PRIVATE[2], ...at(8 * MINUTE) },
    { box: "idle", status: "failed", httpStatus: 500, error: PRIVATE[2], ...at(7 * MINUTE) },
    { box: "gone", status: "failed", httpStatus: 0, error: PRIVATE[2], finishedAt: iso(6 * MINUTE) },
    { box: "idle", status: "pending", bounces: [
      { box: "idle", at: iso(5 * MINUTE), reason: `refused: ${PRIVATE[2]}` },
      { box: "idle", at: iso(4 * MINUTE), reason: `timed out before the deadline: ${PRIVATE[2]}` },
      { box: "idle", at: iso(3 * MINUTE), reason: `a foreign window: ${PRIVATE[1]}`, fault: "foreign-window" },
    ] },
  ] });
  f.record(id, "2.json", { fault: PRIVATE[1], error: PRIVATE[2] });
  f.runs("fleet-freeze-day.json", { day: "d", startedAt: iso(0), checkedAt: iso(0), missed: {
    held: { why: "not-held", reason: PRIVATE[2], since: iso(90 * MINUTE) }, idle: { why: "not-reached", reason: "x", since: iso(MINUTE) } } });
  const watch = [{ id: "box:shared:reader-restarted:1", at: now - MINUTE, kind: "reader-restarted", reader: "none" },
    { id: "box:shared:memory-low:0", at: now - 120 * MINUTE, kind: "memory-low", reader: "none" }];
  f.runs("fleet-box-watch.json", { version: 1, at: now, boxes: { shared: quiet(now, 0, { errors: watch }), off: quiet(now, 0, { silentSaid: true }) } });
  f.json(f.sinceRecord, { version: 1, sweptAt: iso(30 * MINUTE), boxes: {
    swept: { unreachableSince: iso(35 * MINUTE) }, parked: { unreachableSince: iso(35 * MINUTE) }, off: { unreachableSince: iso(35 * MINUTE) } } });
  const over = { plays: () => [{ unit: "a11y-fleet-deploy.service", box: "cap", at: now - MINUTE }] };
  const told = errors(f, over);
  const mine = told.errors.map((e) => `${e.kind} ${e.box} ${e.job === "none" ? "none" : e.job.slice(-1)} ${e.reader}`).sort();
  assert.deepEqual(mine, [
    "box-left-job gone 6 none",
    "box-unreachable swept none none",
    "capture-failed idle 6 own",
    "capture-no-answer idle 6 own",
    "capture-refused idle 6 own",
    "capture-timed-out idle 6 own",
    "capture-timed-out idle 6 own",
    "foreign-window idle 6 own",
    "memory-low shared none none",
    "own-nvda-no-document cap 1 own",
    "reader-restarted shared none none",
    "update-failed cap none none",
    "update-failed held none none",
  ]);
  assert.equal(new Set(told.errors.map((e) => e.id)).size, told.errors.length);
  assert.deepEqual(errors(f, over).errors.map((e) => e.id), told.errors.map((e) => e.id), "read again, each has the same id");
  assert.deepEqual(told.unread, []);
  for (const secret of [...PRIVATE, "http"]) assert.ok(!JSON.stringify([told, figures(f, over)]).includes(secret), secret);
});

test("errors are never asked for further back than seven days, and an unreadable source is named", () => {
  const f = known();
  const asked: number[] = [];
  const told = errors(f, { plays: (since) => { asked.push(since); return null; } }, "2000-01-01T00:00:00Z");
  assert.deepEqual(asked, [f.now - 7 * 24 * 3_600_000]);
  assert.deepEqual(told.unread, ["freeze", "plays"]);
  assert.equal(remote(["errors"], { store: f.store }).code, 2);
});

test("a failure of a deploy of named boxes counts, and one of a play that updates nothing does not", () => {
  const failed = (unit?: string) => JSON.stringify({ MESSAGE: "a : ok=3 changed=0 unreachable=0 failed=1 skipped=1", _SYSTEMD_UNIT: unit, __REALTIME_TIMESTAMP: "5000000" });
  const updates = ["a11y-fleet-deploy.service", "a11y-fleet-deploy-my9cx8en-886363.service", "a11y-fleet-patch.service", "a11y-fleet-provision-role.service"];
  const others = ["a11y-fleet-freeze-daily.service", "a11y-fleet-deployed.service", "a11y-fleet-patch-notes.service", undefined];
  const stdout = [...updates, ...others].map(failed).join("\n");
  assert.deepEqual(readPlayFailures(1000, () => ({ status: 0, stdout, stderr: "" }))?.map(({ unit }) => unit), updates);
});

test("the journal is asked for the plays' program, never for units by a pattern, which reads every unit name it holds", () => {
  const asked: string[] = [];
  readPlayFailures(1000, (file, args) => { asked.push(file, ...args); return { status: 0, stdout: "", stderr: "" }; });
  assert.ok(asked.includes("SYSLOG_IDENTIFIER=ansible-playbook"));
  assert.deepEqual(asked.filter((word) => word === "-u" || word.includes("*")), []);
  assert.equal(asked[asked.indexOf("--since") + 1], "@1");
});

test("an update play's failures are the recap lines that count one, and a journal that cannot be read is null", () => {
  const entry = (MESSAGE: string) => JSON.stringify({ MESSAGE, _SYSTEMD_UNIT: "a11y-fleet-patch.service", __REALTIME_TIMESTAMP: "5000000" });
  const recap = (box: string, unreachable: number, failed: number) => `${box}              : ok=3    changed=0    unreachable=${unreachable}    failed=${failed}    skipped=1`;
  const stdout = [entry(recap("a", 0, 0)), entry(recap("b", 0, 1)), entry(recap("c", 1, 0))].join("\n");
  assert.deepEqual(readPlayFailures(1000, () => ({ status: 0, stdout, stderr: "" })), [
    { unit: "a11y-fleet-patch.service", box: "b", at: 5000 }, { unit: "a11y-fleet-patch.service", box: "c", at: 5000 }]);
  assert.deepEqual(readPlayFailures(1000, () => ({ status: 1, stdout: "", stderr: "" })), [], "no match");
  assert.equal(readPlayFailures(1000, () => ({ status: 1, stdout: "", stderr: "Failed to open journal" })), null);
  assert.equal(readPlayFailures(1000, () => ({ status: null, stdout: "", stderr: "ENOENT" })), null);
});

test("the paths the reader spells are the ones their writers use", () => {
  assert.equal(AUTO_OFF_STATE_FILE, DEFAULT_STATE_PATH);
  assert.ok(DEFAULT_PROOF_PATH.endsWith(`/${WAKE_PROOF_FILE}`));
  assert.equal(SINCE_RECORD, SINCE_RECORD_PATH);
});

test("one outage is one line: the sweep tells a box only when the watch cannot, and never a parked one or a host that is no box", () => {
  const f = known();
  const { iso, now } = f;
  const silence = { id: "box:parked:box-unreachable:1", at: now - MINUTE, kind: "box-unreachable", reader: "none" };
  f.runs("fleet-box-watch.json", { version: 1, at: now, boxes: { swept: quiet(now, 0), off: quiet(now, 40 * MINUTE, { quietSince: now }), parked: quiet(now, 0, { errors: [silence] }) } });
  f.json(f.sinceRecord, { version: 1, sweptAt: iso(30 * MINUTE), boxes: { swept: { unreachableSince: iso(35 * MINUTE) }, off: { unreachableSince: iso(35 * MINUTE) } } });
  const plays = () => [{ unit: "a11y-fleet-patch.service", box: "localhost", at: now - MINUTE }];
  assert.deepEqual(errors(f, { plays }).errors.filter((e) => e.job === "none").map((e) => `${e.kind} ${e.box}`), ["box-unreachable off"]);
});

test("silence is told as of the watch's last tick, a watch nobody keeps is not read, and a box's own slow clock loses nothing", () => {
  const f = known();
  const own = { id: "box:idle:1", at: f.now - 3 * 3_600_000, kind: "disk-low", reader: "none" };
  const watch = (at: number) => f.runs("fleet-box-watch.json", { version: 1, at, boxes: { idle: quiet(f.now, 14 * MINUTE, { errors: [own] }) } });
  watch(f.now - 9 * MINUTE);
  assert.deepEqual(lines(figures(f), "box_silent_seconds"), ["idle=300"]);
  assert.equal(states(figures(f)).idle, "idle");
  assert.ok(errors(f).errors.some((e) => e.kind === "disk-low"), "older than `since`, and told all the same");
  watch(f.now - WATCH_STALE_MS - 1);
  assert.ok(lines(figures(f), "source_read").includes("box_watch=0"));
});

test("A11-1092: each idle trial box's seconds, how many idle unkept ones stand while a ticket waits, and how many wait, with no ticket key", () => {
  const boxes = [{ box: "w2", idleSeconds: 900, kept: false }, { box: "w3", idleSeconds: 60, kept: true }, { box: "w4", idleSeconds: null, kept: false }];
  const sent = (waiting: number) => {
    const samples = figures(known(), { trialIdle: () => ({ boxes, waiting, idleMinutesWhileJobWaits: 7 }) });
    assert.deepEqual(lines(samples, "trial_idle_minutes_while_job_waits"), ["=7"]);
    return ["trial_box_idle_seconds", "trial_boxes_idle_while_ticket_waits", "tickets_waiting_for_box"].map((name) => lines(samples, name));
  };
  assert.deepEqual(sent(2), [["w2=900", "w3=60"], ["=1"], ["=2"]]);
  assert.deepEqual(sent(0)[1], ["=0"]);
  assert.deepEqual(sent(1)[1], ["=1"]);
  assert.doesNotMatch(JSON.stringify(figures(known(), { trialIdle: () => ({ boxes, waiting: 1, idleMinutesWhileJobWaits: 0 }) })), /A11-/);
});

test("A11-1159: The boxes dashboard shows the idle trial minutes beside the jobs that wait", () => {
  const { panels } = JSON.parse(readFileSync(new URL("../../grafana/the-boxes.json", import.meta.url), "utf8")) as { panels: { targets?: { expr: string }[] }[] };
  const shown = panels.map((panel) => (panel.targets ?? []).map(({ expr }) => expr));
  assert.ok(shown.some((exprs) => exprs.includes('a11y_fleet_jobs{state="waiting"}') && exprs.includes("a11y_fleet_trial_idle_minutes_while_job_waits")));
});

test("A11-1092: trial waits that cannot be read give no figure, never a zero, and say so", () => {
  for (const trialIdle of [() => null, () => { throw new Error("unreadable"); }]) {
    const samples = figures(known(), { trialIdle });
    assert.deepEqual(samples.filter((s) => /trial|tickets_waiting/.test(s.name)), []);
    assert.ok(lines(samples, "source_read").includes("trial_waits=0"));
  }
});

test("a copy whose updater state is missing marks the copies source unread", () => {
  const f = known();
  rmSync(f.copyStates.jobs);
  assert.ok(lines(figures(f), "source_read").includes("copies=0"));
});

const lowAt = (ago: number, now: number, over: object = {}) => ({ id: `box:idle:memory-low:${ago}`, at: now - ago, kind: "memory-low", reader: "none", ...over });

/** The captures' times and the line's are read off one clock, so a limit can be met exactly. */
const NOW = Date.now();

/** The one low-memory line of `idle`, seen `ago` before now, with the job's captures on it. */
function memoryLine(captures: Parameters<ReturnType<typeof known>["job"]>[1]["captures"], { ago = 5 * MINUTE, job = {} }: { ago?: number; job?: object } = {}) {
  const f = known(NOW);
  f.job(8, { captures, ...job });
  f.runs("fleet-box-watch.json", { version: 1, at: f.now, boxes: { idle: quiet(f.now, 0, { errors: [lowAt(ago, f.now)] }) } });
  const [line] = errors(f).errors.filter((e) => e.kind === "memory-low");
  return `${line!.job === "none" ? "none" : line!.job.slice(-1)} ${line!.reader}`;
}

test("A11-1095: a low-memory line takes the job and reader of the capture under way on its box, else of one ended up to 60 s before", () => {
  const f = fleet(NOW);
  const guidepup = { request: { body: { screenReaderBackend: "guidepup" } } };
  const running = [{ box: "idle", status: "dispatched" as const, startedAt: f.iso(6 * MINUTE) }];
  const ended = (before: number) => [{ box: "idle", status: "done" as const, startedAt: f.iso(10 * MINUTE), finishedAt: f.iso(5 * MINUTE + before) }];
  assert.equal(memoryLine(running, { job: guidepup }), "8 guidepup");
  assert.equal(memoryLine(running), "8 own");
  assert.equal(memoryLine([{ box: "idle", status: "done", startedAt: f.iso(6 * MINUTE), finishedAt: f.iso(4 * MINUTE) }]), "8 own", "ended after the line");
  assert.equal(memoryLine(ended(59_000)), "8 own", "in the gap between two captures");
  assert.equal(memoryLine(ended(61_000)), "none none", "ended too long before");
  assert.equal(memoryLine([]), "none none");
  assert.equal(memoryLine([{ ...running[0]!, box: "cap" }]), "none none", "the capture is on another box");
  assert.equal(memoryLine([{ box: "idle", status: "dispatched", startedAt: f.iso(4 * MINUTE) }]), "none none", "started after the line");
  assert.equal(memoryLine(running, { job: { state: { state: "failed" } } }), "none none", "a job that stopped has nothing under way");
  assert.equal(memoryLine(running, { job: { request: { kind: "facts", version: 3 } } }), "none none", "a facts read is no capture");
});

test("A11-1095: a capture that was handed back within a minute of the line is still its job's, and a refused one never is", () => {
  const f = fleet(NOW);
  const bounced = (ago: number, reason = "timed out before the deadline", box = "idle") => [{ box: "cap", status: "pending" as const, bounces: [{ box, at: f.iso(ago), reason }] }];
  assert.equal(memoryLine(bounced(5 * MINUTE + 30_000)), "8 own", "ended just before");
  assert.equal(memoryLine(bounced(5 * MINUTE - 60_000)), "8 own", "was under way");
  assert.equal(memoryLine(bounced(5 * MINUTE - 61_000)), "none none", "too long after to be told");
  assert.equal(memoryLine(bounced(5 * MINUTE + 61_000)), "none none", "ended too long before");
  assert.equal(memoryLine(bounced(5 * MINUTE, "refused: busy")), "none none");
  assert.equal(memoryLine(bounced(5 * MINUTE, "timed out", "cap")), "none none", "handed back by another box");
});

test("A11-1095: of two captures the one under way is the line's, not the one that just ended", () => {
  const f = fleet(NOW);
  const captures = [
    { box: "idle", status: "dispatched" as const, case: "b", startedAt: f.iso(5 * MINUTE + 10_000) },
    { box: "idle", status: "done" as const, case: "a", startedAt: f.iso(8 * MINUTE), finishedAt: f.iso(5 * MINUTE + 20_000) },
  ];
  const request = { cases: [{ id: "a", body: {} }, { id: "b", body: { screenReaderBackend: "guidepup" } }] };
  for (const order of [captures, [...captures].reverse()]) assert.equal(memoryLine(order, { job: { request } }), "8 guidepup");
});

test("A11-1095: the program goes with a low-memory line, and other errors get no job from a running capture", () => {
  const f = known();
  f.job(8, { captures: [{ box: "idle", status: "dispatched", startedAt: f.iso(6 * MINUTE) }] });
  const restarted = { id: "box:idle:reader-restarted:1", at: f.now - MINUTE, kind: "reader-restarted", reader: "none" };
  f.runs("fleet-box-watch.json", { version: 1, at: f.now, boxes: { idle: quiet(f.now, 0, { errors: [lowAt(MINUTE, f.now, { process: "msedge.exe", processMb: 1345 }), restarted] }) } });
  const told = errors(f).errors.filter((e) => e.box === "idle").map(({ kind, job, process, processMb }) => [kind, job === "none", process, processMb]);
  assert.deepEqual(told.sort(), [["memory-low", false, "msedge.exe", 1345], ["reader-restarted", true, undefined, undefined]]);
});

type Captures = Parameters<ReturnType<typeof known>["job"]>[1]["captures"];
type Crash = { kind?: "browser-crashed" | "edge-frozen"; during?: string; here?: { from: number; to: number }; reader?: string };

/** The one crash line of `idle`, with these jobs on it, each by its number. `here` is when the crash was, on the control machine's clock. */
function crashLine(jobs: Record<number, Captures>, { reader = "none", kind = "browser-crashed", ...crash }: Crash) {
  const f = known(NOW);
  for (const [n, captures] of Object.entries(jobs)) f.job(Number(n), { captures });
  const error = { id: "box:idle:1", at: f.now - 5 * MINUTE, kind, reader, ...crash };
  f.runs("fleet-box-watch.json", { version: 1, at: f.now, boxes: { idle: quiet(f.now, 0, { errors: [error] }) } });
  const [line] = errors(f).errors.filter((e) => e.kind === kind);
  assert.ok(!("here" in line!), "the window is no part of a line");
  return `${line!.job === "none" ? "none" : line!.job.slice(-1)} ${line!.reader}`;
}

/** A window of the control machine's clock, from and to so long ago. */
const between = (fromAgo: number, toAgo: number) => ({ from: NOW - fromAgo, to: NOW - toAgo });
const ran = (startedAgo: number, endedAgo?: number, box = "idle") => ({ box, startedAt: new Date(NOW - startedAgo).toISOString(),
  ...(endedAgo === undefined ? { status: "dispatched" as const } : { status: "done" as const, finishedAt: new Date(NOW - endedAgo).toISOString() }) });
const SECOND = 1000;

test("A11-1151: a crashed browser's line names the job and reader of the one capture that could have held it", () => {
  const here = between(3 * MINUTE + 8 * SECOND, 3 * MINUTE);
  assert.equal(crashLine({ 8: [ran(6 * MINUTE)] }, { during: "capture", here }), "8 own");
  assert.equal(crashLine({ 8: [ran(6 * MINUTE)] }, { here }), "8 own", "a worker too old to say when");
  assert.equal(crashLine({ 8: [ran(3 * MINUTE + 4 * SECOND)] }, { during: "capture", here }), "8 own", "started inside the window");
  assert.equal(crashLine({ 8: [ran(3 * MINUTE)] }, { during: "capture", here }), "8 own", "started at its end");
  assert.equal(crashLine({ 8: [ran(6 * MINUTE, 3 * MINUTE + 8 * SECOND)] }, { during: "capture", here }), "8 own", "ended at its start");
  assert.equal(crashLine({ 8: [ran(6 * MINUTE, undefined, "cap")] }, { during: "capture", here }), "none none", "on another box");
});

test("A11-1161: a frozen browser's line names the job and reader of the one capture that could have held it, or no job where two could", () => {
  const here = between(3 * MINUTE + 8 * SECOND, 3 * MINUTE);
  assert.equal(crashLine({ 8: [ran(6 * MINUTE)] }, { kind: "edge-frozen", here }), "8 own");
  assert.equal(crashLine({ 8: [ran(6 * MINUTE, 3 * MINUTE + 4 * SECOND)], 9: [ran(3 * MINUTE + 2 * SECOND)] }, { kind: "edge-frozen", here, reader: "own" }), "none own");
});

test("A11-1161: a capture that failed as edge-frozen adds no second line, and one that failed as browser-lost keeps its own", () => {
  const f = known(NOW);
  const failed = (file: string) => ({ box: "idle", status: "failed" as const, httpStatus: 500, file, startedAt: f.iso(8 * MINUTE), finishedAt: f.iso(5 * MINUTE) });
  const id = f.job(8, { captures: [failed("1.json"), failed("2.json")] });
  f.record(id, "1.json", { fault: "edge-frozen" });
  f.record(id, "2.json", { fault: "browser-lost" });
  assert.deepEqual(errors(f).errors.filter((e) => e.box === "idle").map((e) => e.kind), ["browser-lost"]);
});

test("A11-1151: a box 13 s ahead at a capture boundary is not given the next capture's job", () => {
  // Job 8 ended 3 min 10 s ago and job 9 started 3 min ago. The box's clock puts a crash of job 8 inside job 9.
  const jobs = { 8: [ran(6 * MINUTE, 3 * MINUTE + 10 * SECOND)], 9: [ran(3 * MINUTE)] };
  const crashedAt = 3 * MINUTE + 11 * SECOND;
  assert.equal(crashLine(jobs, { during: "capture", here: between(crashedAt + 6 * SECOND, crashedAt - 2 * SECOND) }), "8 own", "job 9 had not started");
  assert.equal(crashLine(jobs, { during: "capture", here: between(3 * MINUTE + 12 * SECOND, 3 * MINUTE - 2 * SECOND) }), "none none", "either could be it");
  assert.equal(crashLine(jobs, { during: "capture", here: between(3 * MINUTE + 12 * SECOND, 3 * MINUTE - 2 * SECOND), reader: "own" }), "none own", "the box's own reader is kept");
});

test("A11-1151: two captures of one job across the window still name it", () => {
  const passes = [ran(6 * MINUTE, 3 * MINUTE + 2 * SECOND), ran(3 * MINUTE)];
  assert.equal(crashLine({ 8: passes }, { during: "capture", here: between(3 * MINUTE + 6 * SECOND, 3 * MINUTE - 2 * SECOND) }), "8 own");
});

test("A11-1151: no job is named without the box's clock or for a browser no capture had, and only a closing one may have outlasted its capture", () => {
  const running = { 8: [ran(6 * MINUTE)] };
  const here = between(3 * MINUTE + 8 * SECOND, 3 * MINUTE);
  assert.equal(crashLine(running, { during: "capture" }), "none none", "the box's clock is unknown");
  assert.equal(crashLine(running, { during: "waiting", here }), "none none");
  const ended = (before: number) => ({ 8: [ran(9 * MINUTE, 3 * MINUTE + 8 * SECOND + before)] });
  assert.equal(crashLine(ended(60 * SECOND), { during: "closing", here }), "8 own");
  assert.equal(crashLine(ended(61 * SECOND), { during: "closing", here }), "none none");
  assert.equal(crashLine(ended(SECOND), { during: "capture", here }), "none none", "that capture was over");
  assert.equal(crashLine(ended(SECOND), { here }), "none none");
});

test("A11-1095: a box the power-off switched off has no free-memory figure, however fresh its answer, unless a lease holds it", () => {
  const f = known();
  const free = quiet(f.now, 0, { freeMemoryMb: 1 });
  f.runs("fleet-box-watch.json", { version: 1, at: f.now, boxes: { off: free, held: free, idle: free } });
  const boxes = () => figures(f).filter((s) => s.name === "a11y_fleet_box_memory_free_bytes").map((s) => s.labels.box);
  assert.deepEqual(boxes(), ["held", "idle"]);
  f.runs("fleet-auto-off-state.json", { shutdownRequestedAt: { off: f.now, held: f.now } });
  assert.deepEqual(boxes(), ["held", "idle"], "a leased box is on");
  rmSync(join(f.dir, "control", "runs", "fleet-auto-off-state.json"));
  assert.deepEqual(boxes(), ["held"], "with the power-off's state unread, only a lease says a box is on");
  writeFileSync(join(f.dir, "broken.json"), "{");
  assert.deepEqual(lines(figures(f, { ledgerPath: join(f.dir, "broken.json") }), "box_memory_free_bytes"), [], "nor with the ledger unread");
});

test("A11-1095: free memory is sent in bytes for a box that answered in the last 2 minutes and is not parked", () => {
  const f = known();
  const { now } = f;
  const free = (ago: number, mb: number | null = 100) => quiet(now, ago, { freeMemoryMb: mb });
  f.runs("fleet-box-watch.json", { version: 1, at: now, boxes: {
    cap: free(0, 2), held: free(2 * MINUTE - 1), gone: free(2 * MINUTE), parked: free(0), idle: free(0, null), shared: quiet(now, 0),
    off: free(0), swept: { ...free(0), answeredAt: null } } });
  assert.deepEqual(lines(figures(f), "box_memory_free_bytes"), [`cap=${2 * 1024 * 1024}`, `held=${100 * 1024 * 1024}`]);
  assert.deepEqual(lines(figures(f, { inventory: () => { throw new Error("x"); } }), "box_memory_free_bytes"), []);
});

test("A11-1095: the line's capture at its limits: started at the line's time, ended exactly 60 s before, handed back exactly 60 s after", () => {
  const f = fleet(NOW);
  const at = 5 * MINUTE;
  const done = (startedAgo: number, endedAgo: number) => [{ box: "idle", status: "done" as const, startedAt: f.iso(startedAgo), finishedAt: f.iso(endedAgo) }];
  const bounced = (ago: number) => [{ box: "cap", status: "pending" as const, bounces: [{ box: "idle", at: f.iso(ago), reason: "timed out" }] }];
  assert.equal(memoryLine([{ box: "idle", status: "dispatched", startedAt: f.iso(at) }]), "8 own");
  assert.equal(memoryLine(done(10 * MINUTE, at + 60_000)), "8 own");
  assert.equal(memoryLine(done(10 * MINUTE, at + 60_001)), "none none");
  assert.equal(memoryLine(bounced(at - 60_000)), "8 own");
  assert.equal(memoryLine(bounced(at - 60_001)), "none none");
});

test("A11-1095: of several captures near a line: under way before ended, then the last to end, then the last to start", () => {
  const f = fleet(NOW);
  const own = { id: "own", body: { screenReaderBackend: "own" } };
  const request = { cases: [own, { id: "gp", body: { screenReaderBackend: "guidepup" } }] };
  const run = (name: string, startedAgo: number, endedAgo?: number) => ({ box: "idle", case: name, startedAt: f.iso(startedAgo),
    ...(endedAgo === undefined ? { status: "dispatched" as const } : { status: "done" as const, finishedAt: f.iso(endedAgo) }) });
  const handedBack = { box: "cap", case: "own", status: "pending" as const, bounces: [{ box: "idle", at: f.iso(5 * MINUTE - 30_000), reason: "timed out" }] };
  const reader = (captures: ReturnType<typeof run>[] | (typeof handedBack | ReturnType<typeof run>)[]) =>
    [captures, [...captures].reverse()].map((order) => memoryLine(order, { job: { request } }));
  const both = ["8 own", "8 own"];
  assert.deepEqual(reader([handedBack, run("gp", 8 * MINUTE, 5 * MINUTE + 10_000)]), both, "under way, though its start is unknown");
  assert.deepEqual(reader([run("own", 9 * MINUTE, 5 * MINUTE + 10_000), run("gp", 8 * MINUTE, 5 * MINUTE + 20_000)]), both, "ended last, though started first");
  assert.deepEqual(reader([run("own", 6 * MINUTE), run("gp", 7 * MINUTE)]), both, "started last");
  assert.deepEqual(reader([run("own", 9 * MINUTE, 4 * MINUTE), run("gp", 10 * MINUTE, 1 * MINUTE)]), ["8 own", "8 own"], "both under way at the line, whenever they ended later");
});

test("A11-1095: a low-memory line is told without the jobs, and a box's own error keeps its reader", () => {
  const f = known();
  const disk = { id: "box:idle:1", at: f.now - MINUTE, kind: "disk-low", reader: "own" };
  f.runs("fleet-box-watch.json", { version: 1, at: f.now, boxes: { idle: quiet(f.now, 0, { errors: [lowAt(MINUTE, f.now), disk] }) } });
  const told = errors(f, { storeDir: join(f.dir, "nowhere") }).errors.filter((e) => e.box === "idle").map((e) => `${e.kind} ${e.job} ${e.reader}`);
  assert.deepEqual(told.sort(), ["disk-low none own", "memory-low none none"]);
});
