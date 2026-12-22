/** When a copy of control is listed for the board, since when and why (A11-839). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgeControlMachine, judgeCopy, readControlMachineCopies, readInstalledCli } from "./alerts.ts";
import type { CopyReading } from "./alerts.ts";
import { copiesOnMain, copyAt } from "./copies.fixture.ts";
import type { Failure, FollowState } from "./state.ts";

const NOW = new Date("2026-12-22T12:00:00.000Z");
const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const failing = (since: string, reason = "ERR_PNPM_NO_MATCH"): Failure => ({ since, at: hoursAgo(0), step: "install", reason, commit: null });
const alertFor = (reading: CopyReading) => judgeCopy(reading, { now: NOW }).alert;
const withState = (over: Partial<FollowState>): CopyReading => copyAt(NOW, over);

test("a copy on main with its updater running is not listed", () => {
  assert.deepEqual(judgeControlMachine(copiesOnMain(NOW), { now: NOW, manifestUnread: null }).map(({ alert }) => alert), [null, null]);
});

test("a copy 25 h behind main is listed since then, and one 23 h behind is not", () => {
  assert.deepEqual(alertFor(withState({ behindSince: hoursAgo(25) })),
    { box: "control-machine:/root/control", condition: "off-build", since: hoursAgo(25), check: "copy", reason: `behind main since ${hoursAgo(25)}` });
  const recent = judgeCopy(withState({ behindSince: hoursAgo(23) }), { now: NOW });
  assert.equal(recent.alert, null);
  assert.equal(recent.status.behindSince, hoursAgo(23), "a person is still told");
});

test("a missing state file is listed since the pins last changed, or now when nothing dates it", () => {
  const missing: CopyReading = { ...copyAt(NOW), state: null };
  assert.equal(alertFor({ ...missing, pinsChangedAt: hoursAgo(5) })?.since, hoursAgo(5));
  assert.equal(alertFor(missing)?.since, NOW.toISOString());
  assert.match(alertFor(missing)!.reason, /left no record/);
});

test("a state file that is JSON and not a state is as good as missing", () => {
  const whole = copyAt(NOW).state!;
  for (const damaged of [{}, "text", { ...whole, checkedAt: "yesterday" }, { ...whole, behindSince: "long ago" }, { ...whole, head: 5 },
    { ...whole, failure: {} }, { ...whole, failure: "boom" }, { ...whole, failure: failing(hoursAgo(1), null as unknown as string) }]) {
    assert.match(alertFor({ ...copyAt(NOW), state: damaged as FollowState })!.reason, /^its updater has left no record/, JSON.stringify(damaged));
  }
});

test("a copy whose position is unknown, or whose play was cut short, does not read as on main, and is not listed", () => {
  for (const [over, words] of [[{ head: null }, /git could not say where it is/], [{ unfinishedPlayFrom: "18b0ccc5d" }, /from 18b0ccc5d has not finished/]] as const) {
    const { alert, status } = judgeCopy(withState(over), { now: NOW });
    assert.equal(alert, null);
    assert.match(status.failure ?? "", words);
  }
});

test("a state file not written for 25 h is listed since it was, and one of 23 h is not", () => {
  assert.equal(alertFor(withState({ checkedAt: hoursAgo(25) }))?.since, hoursAgo(25));
  assert.equal(alertFor(withState({ checkedAt: hoursAgo(23) })), null);
});

test("a failed follow of /root/control is listed at once; another copy's only after 24 h, though it may not know that it is behind", () => {
  const copies = (since: string) => ({ control: withState({ failure: failing(since) }), jobs: withState({ failure: failing(since) }) });
  const listed = (since: string) => judgeControlMachine(copies(since), { now: NOW, manifestUnread: null }).map(({ alert }) => alert?.since ?? null);
  assert.deepEqual(listed(hoursAgo(1)), [hoursAgo(1), null]);
  assert.deepEqual(listed(hoursAgo(25)), [hoursAgo(25), hoursAgo(25)]);
});

test("a manifest that cannot be read is the control copy's alert, since its follow began to fail or else since the pins changed", () => {
  const listed = (over: Partial<FollowState>) =>
    judgeControlMachine({ ...copiesOnMain(NOW), control: { ...withState(over), pinsChangedAt: hoursAgo(2) } }, { now: NOW, manifestUnread: "0.23.11 is\ninstalled" });
  const [control, jobs] = listed({});
  assert.deepEqual([control!.alert?.since, control!.alert?.reason], [hoursAgo(2), "the manifest could not be read: 0.23.11 is installed"]);
  assert.equal(jobs!.alert, null);
  assert.equal(listed({ failure: failing(hoursAgo(3)) })[0]!.alert?.since, hoursAgo(3));
});

test("a copy with several faults is one entry, since the first of them, naming each; no address is repeated", () => {
  const { alert, status } = judgeCopy(withState({ behindSince: hoursAgo(30), failure: failing(hoursAgo(26), "ssh: connect to host 192.0.2.7") }), { now: NOW });
  assert.equal(alert?.since, hoursAgo(30));
  assert.equal(alert?.reason, `install failed: ssh: connect to host another address; behind main since ${hoursAgo(30)}`);
  assert.equal(status.failure, "install failed: ssh: connect to host another address");
});

/** Run `body` with an empty folder as HOME, and the state files where a user's updater leaves them. */
function atHome(body: (home: string) => void): void {
  const home = mkdtempSync(join(tmpdir(), "copy-alerts-"));
  const before = { HOME: process.env.HOME, A11Y_CHECKOUT_FOLLOW_DIR: process.env.A11Y_CHECKOUT_FOLLOW_DIR };
  process.env.HOME = home;
  process.env.A11Y_CHECKOUT_FOLLOW_DIR = join(home, "state");
  mkdirSync(join(home, "state"));
  try { body(home); } finally {
    for (const [name, value] of Object.entries(before)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    rmSync(home, { recursive: true, force: true });
  }
}

test("each copy on the control machine is read from its own state file and dated by its own pins", () => atHome((home) => {
  const pins = join(home, "deploy-pins.json");
  writeFileSync(pins, "{}");
  utimesSync(pins, new Date(hoursAgo(4)), new Date(hoursAgo(4)));
  writeFileSync(join(home, "state/fleet-jobs.json"), JSON.stringify(copyAt(NOW, { copy: "fleet-jobs" }).state));
  const { control, jobs } = readControlMachineCopies({ control: home, jobs: join(home, "absent") });
  assert.deepEqual([control.name, control.state, control.pinsChangedAt], ["control-machine:/root/control", null, hoursAgo(4)]);
  assert.deepEqual([jobs.name, jobs.state?.copy, jobs.pinsChangedAt], ["control-machine:/root/fleet-jobs", "fleet-jobs", null]);
}));

test("the agents host's command is judged only when it is the installed copy that runs", () => atHome((home) => {
  const checkout = join(home, "elsewhere"), installed = join(home, ".atomaut/fleet-cli");
  mkdirSync(checkout);
  assert.equal(readInstalledCli(checkout), null, "there is no installed copy");
  mkdirSync(join(home, ".atomaut"));
  symlinkSync(checkout, installed);
  assert.equal(readInstalledCli(checkout)?.name, "agents-host:~/.atomaut/fleet-cli");
  assert.equal(readInstalledCli(home), null);
}));
