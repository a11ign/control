/** The client half of `fleet status` (A11-784): its output, its exit codes, and the real `cli.ts` started as a process the way the host's wrapper starts it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { statusCommand, tableOf } from "./command.ts";
import type { StatusReply } from "./command.ts";
import { copyAt } from "../checkout-follow/copies.fixture.ts";
import type { CopyReading } from "../checkout-follow/alerts.ts";

const ANSWER = { readAt: "2026-12-21T02:00:00.000Z", sweptAt: "2026-12-21T01:50:00.000Z",
  boxAlerts: [{ box: "a11y-worker-2", condition: "unreachable", since: "2026-12-20T00:00:00.000Z" }, { box: "a11y-worker-9", condition: "off-build", since: "2026-12-21T00:00:00.000Z" }], parked: [], trials: [], trialsUnread: null, copies: [] };
const NOW = new Date(ANSWER.readAt);
const ok = (answer: unknown): StatusReply => ({ reached: true, code: 0, stdout: `${JSON.stringify(answer)}\n`, stderr: "" });

function run(args: string[], reply: StatusReply, installedCli: CopyReading | null = null) {
  let out = "", err = "";
  const code = statusCommand(args, { call: () => reply, out: (t) => { out += t; }, err: (t) => { err += t; }, installedCli: () => installedCli, now: () => NOW });
  return { code, out, err };
}

test("--json prints the answer whole, and exits 0 with alerts present", () => {
  const r = run(["--json"], ok(ANSWER));
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out), ANSWER);
  assert.equal(r.err, "");
});

test("without --json it prints one line per box (name, condition, hours, since) and the sweep's time", () => {
  const r = run([], ok(ANSWER));
  assert.equal(r.code, 0);
  assert.deepEqual(r.out.trimEnd().split("\n"), [
    "a11y-worker-2  unreachable  26 h  since 2026-12-20T00:00:00.000Z",
    "a11y-worker-9  off-build  2 h  since 2026-12-21T00:00:00.000Z",
    "swept 2026-12-21T01:50:00.000Z",
  ]);
});

test("an empty list prints that no box is over its threshold, and exits 0", () => {
  assert.deepEqual(tableOf({ ...ANSWER, boxAlerts: [] }), ["no box is over its threshold", `swept ${ANSWER.sweptAt}`]);
  assert.equal(run(["--json"], ok({ ...ANSWER, boxAlerts: [] })).code, 0);
});

const FAILURES: [string, StatusReply, RegExp][] = [
  ["an unreached control plane", { reached: false, code: 255, stdout: "", stderr: "ssh: connect to host timed out\n" }, /^could not reach the control plane: ssh: connect/],
  ["a refusal of the remote half", { reached: true, code: 1, stdout: "", stderr: "the box record is 30 h old\n" }, /^the box record is 30 h old/],
  ["a cut answer", { reached: true, code: 0, stdout: JSON.stringify(ANSWER).slice(0, 40), stderr: "" }, /^the control plane answered, but its answer is not whole JSON/],
  ["an answer with no boxAlerts", ok({ readAt: "x", sweptAt: "y" }), /^the control plane answered, but its answer has no boxAlerts list/],
];
for (const [name, reply, first] of FAILURES) {
  test(`${name} exits 1 with nothing on stdout and the reason first on stderr`, () => {
    const r = run(["--json"], reply);
    assert.equal(r.code, 1);
    assert.equal(r.out, "");
    assert.match(r.err.split("\n")[0]!, first);
  });
}

test("an unknown flag or a positional is refused with exit 2", () => {
  for (const args of [["--yaml"], ["now"]]) {
    const r = run(args, ok(ANSWER));
    assert.equal(r.code, 2);
    assert.equal(r.out, "");
    assert.match(r.err, /usage: fleet status \[--json\]/);
  }
});

test("the real client, started as a process through the control plane's ssh route, prints the answer (it does not deadlock on import)", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-status-cli-"));
  try {
    const key = join(dir, "key");
    writeFileSync(key, "");
    writeFileSync(join(dir, "ssh"), `#!/bin/sh\necho '${JSON.stringify(ANSWER)}'\n`);
    chmodSync(join(dir, "ssh"), 0o755);
    const cli = new URL("../fleet-jobs/cli.ts", import.meta.url).pathname;
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, A11Y_CONTROL_HOST: "192.0.2.7", A11Y_PVE_KEY: key, HOME: dir };
    const json = spawnSync(process.execPath, [cli, "status", "--json"], { encoding: "utf8", env, timeout: 60_000 });
    assert.equal(json.status, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout), ANSWER);
    const table = spawnSync(process.execPath, [cli, "status"], { encoding: "utf8", env, timeout: 60_000 });
    assert.equal(table.status, 0, table.stderr);
    assert.match(table.stdout, /^a11y-worker-2 {2}unreachable/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a client that cannot even start the call (no control-plane address) exits 1 with the reason, not 2", () => {
  let err = "";
  const code = statusCommand(["--json"], { call: () => { throw new Error("A11Y_CONTROL_HOST is required and has no default"); }, out: () => {}, err: (t) => { err += t; } });
  assert.equal(code, 1);
  assert.match(err.split("\n")[0]!, /A11Y_CONTROL_HOST is required/);
});

const CLI = "agents-host:~/.atomaut/fleet-cli";
const DAY_BEFORE = "2026-12-19T02:00:00.000Z";

test("A11-839: this host's own checkout is added to the control plane's answer: listed when it is over a day behind, and not when it is on main", () => {
  const behind = JSON.parse(run(["--json"], ok(ANSWER), copyAt(NOW, { behindSince: DAY_BEFORE }, CLI)).out);
  assert.deepEqual(behind.boxAlerts.slice(0, 2), ANSWER.boxAlerts);
  assert.deepEqual(behind.boxAlerts.slice(2), [{ box: CLI, condition: "off-build", since: DAY_BEFORE, check: "copy", reason: `behind main since ${DAY_BEFORE}` }]);
  const current = JSON.parse(run(["--json"], ok(ANSWER), copyAt(NOW, {}, CLI)).out);
  assert.deepEqual(current.boxAlerts, ANSWER.boxAlerts);
  assert.deepEqual(current.copies.map(({ copy, failure }: Record<string, unknown>) => [copy, failure]), [[CLI, null]]);
});

test("A11-839: an answer from a control plane that lists no copies yet still gets this host's", () => {
  const older: Partial<typeof ANSWER> = { ...ANSWER };
  delete older.copies;
  assert.equal(JSON.parse(run(["--json"], ok(older), copyAt(NOW, {}, CLI)).out).copies.length, 1);
});

test("A11-839: the table prints one line per copy, with its commit and what is wrong with it", () => {
  const failure = { since: DAY_BEFORE, at: DAY_BEFORE, step: "play" as const, reason: "the heartbeat is old", commit: null };
  const lines = (over: Parameters<typeof copyAt>[1]) => run([], ok({ ...ANSWER, boxAlerts: [] }), copyAt(NOW, over, CLI)).out.trimEnd().split("\n");
  assert.deepEqual(lines({}), ["no box is over its threshold", `copy ${CLI} at b88c94937: on main`, `swept ${ANSWER.sweptAt}`]);
  assert.deepEqual(lines({ failure, behindSince: DAY_BEFORE }).slice(0, 2),
    [`${CLI}  off-build  48 h  since ${DAY_BEFORE}`, `copy ${CLI} at b88c94937: play failed: the heartbeat is old; behind main since ${DAY_BEFORE}`]);
});

test("A11-1092: the table says of an idle trial what the control plane sent, says when it could not tell, and reads an older control plane that sends neither", () => {
  const trial = { box: "a11y-worker-10", owner: "A11-1050", release: "r@1.0.0", startedAt: "2026-12-21T01:00:00.000Z", owned: true, unownedSince: null, lastSeen: null, orphaned: false };
  const idle = { idleSince: "2026-12-21T01:18:00.000Z", waiting: ["A11-1046"], ask: "not told yet", askReason: null, keptUntil: null, keptReason: null };
  const table = (answer: object): string[] => run([], ok({ ...ANSWER, ...answer })).out.split("\n").filter((line) => line.startsWith("TRIAL"));
  const line = "TRIAL a11y-worker-10: r@1.0.0 for A11-1050 since 2026-12-21T01:00:00.000Z";
  assert.deepEqual(table({ trials: [{ ...trial, ...idle }], trialIdleUnread: null }), [`${line}; idle 42 min; A11-1046 waits for a box; A11-1050 not told yet`]);
  assert.deepEqual(table({ trials: [trial] }), [line]);
  assert.deepEqual(table({ trials: [trial], trialIdleUnread: "no job store" }), [line, "TRIAL idle boxes and waits unread: no job store"]);
});
