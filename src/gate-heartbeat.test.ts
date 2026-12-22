/**
 * #3851: the control plane's external heartbeat. Every clock, answer, send and file is injected, so the decision is
 * proven offline, and the CLI tests run the script with `fetch` replaced, so nothing here reaches a network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  STALE_AFTER_MS, REMIND_AFTER_MS, READ_TIMEOUT_MS, RECEIVER_URL, TELEGRAM_TOKEN_FILE, EMPTY_STATE, askReceiver, judge, run, stateFrom,
  telegramSender, chatIdFrom, type Answer, type State,
} from "./gate-heartbeat.ts";
import { parse } from "yaml";
import { shippedControlUnits } from "./control-unit-drift.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ANSIBLE = join(HERE, "..", "ansible");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-10-06T20:00:00Z");

const GOOD: Answer = { kind: "receiver" };
const SILENT: Answer = { kind: "none", reason: "ECONNREFUSED" };
const WRONG: Answer = { kind: "other", reason: "HTTP 502, not the receiver's answer" };

/** A run of the whole decision against a scripted clock, recording what was sent and what was remembered. */
function harness(initial: State = { ...EMPTY_STATE, lastGoodAtMs: NOW }) {
  let state = initial;
  const sent: string[] = [];
  let sendOk = true;
  const step = (minutesAfterNow: number, answer: Answer) => run({
    now: () => NOW + minutesAfterNow * MINUTE,
    ask: async () => answer,
    send: async (text: string) => { if (sendOk) sent.push(text); return sendOk ? { ok: true } : { ok: false, reason: "refused" }; },
    loadState: () => state,
    saveState: (s: State) => { state = s; },
  });
  return { step, sent, state: () => state, sendWorks: (ok: boolean) => { sendOk = ok; } };
}

// ---------------------------------------------------------------------------------------------------------
// judge -- the three verdicts and the ten-minute boundary.
// ---------------------------------------------------------------------------------------------------------

test("judge: ten minutes without a good answer is still fresh, a moment more is stale or cannot-tell", () => {
  assert.equal(STALE_AFTER_MS, 10 * MINUTE);
  assert.deepEqual(judge(GOOD, null, NOW), { status: "fresh", lastGoodAtMs: NOW });
  for (const bad of [SILENT, WRONG]) assert.equal(judge(bad, NOW - STALE_AFTER_MS, NOW).status, "fresh", bad.kind);
  assert.equal(judge(SILENT, NOW - STALE_AFTER_MS - 1, NOW).status, "stale");
  assert.equal(judge(WRONG, NOW - STALE_AFTER_MS - 1, NOW).status, "cannot-tell");
});

test("judge: with no good answer ever recorded, any failure is cannot-tell, never fresh and never stale", () => {
  for (const bad of [SILENT, WRONG]) assert.equal(judge(bad, null, NOW).status, "cannot-tell", bad.kind);
});

// ---------------------------------------------------------------------------------------------------------
// run -- one message per outage, a daily reminder, a recovery, and what is kept.
// ---------------------------------------------------------------------------------------------------------

test("a short receiver restart stays fresh and says nothing", async () => {
  const h = harness();
  for (const minute of [1, 5, 10]) assert.equal((await h.step(minute, SILENT)).verdict.status, "fresh");
  await h.step(11, GOOD);
  assert.equal(h.sent.length, 0);
});

test("an outage sends one message, a reminder at 24 hours and not before, then one recovery", async () => {
  const h = harness();
  await h.step(11, SILENT);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0], /STALE.*ECONNREFUSED.*11 min ago.*network or Funnel/);

  await h.step(12, SILENT);
  await h.step(11 + REMIND_AFTER_MS / MINUTE - 1, SILENT);
  assert.equal(h.sent.length, 1, "the same outage, inside a day: no second message");

  await h.step(11 + REMIND_AFTER_MS / MINUTE, SILENT);
  assert.equal(h.sent.length, 2);
  assert.match(h.sent[1], /STALE.*24 h ago/, "the reminder says how long it has lasted");
  assert.equal(REMIND_AFTER_MS, 24 * HOUR);

  const back = 12 + REMIND_AFTER_MS / MINUTE;
  await h.step(back, GOOD);
  await h.step(back + 1, GOOD);
  assert.equal(h.sent.length, 3);
  assert.match(h.sent[2], /RECOVERED/);

  await h.step(back + 20, SILENT);
  assert.equal(h.sent.length, 4, "re-armed for the next outage");
});

test("never a good answer: the message says since when, and the reminder how long", async () => {
  const h = harness(EMPTY_STATE);
  await h.step(0, WRONG);
  await h.step(24 * 60, WRONG);
  assert.match(h.sent[0], /CANNOT TELL.*HTTP 502.*not "alive"/);
  assert.match(h.sent[1], /No good answer since 2026-10-06T20:00:00\.000Z \(24 h\)/);
});

test("a change of bad verdict is a new message", async () => {
  const h = harness();
  await h.step(11, SILENT);
  await h.step(12, WRONG);
  assert.equal(h.sent.length, 2);
  assert.match(h.sent[1], /CANNOT TELL/);
});

test("a message that did not leave is not counted as told: the next run retries it and the run reports the failure", async () => {
  const h = harness();
  h.sendWorks(false);
  const first = await h.step(11, SILENT);
  assert.equal(h.state().standing, "none");
  assert.equal(h.state().toldAtMs, null);
  assert.match(first.failure ?? "", /not sent, will retry/);

  h.sendWorks(true);
  assert.equal((await h.step(12, SILENT)).failure, null);
  assert.equal(h.sent.length, 1);
  assert.equal(h.state().standing, "stale");
});

test("a failed recovery send still records the good answer, so a blip after it is not an outage", async () => {
  const h = harness({ standing: "stale", toldAtMs: NOW, lastGoodAtMs: NOW - HOUR, badSinceMs: NOW });
  h.sendWorks(false);
  await h.step(1, GOOD);
  assert.equal(h.state().lastGoodAtMs, NOW + MINUTE);
  assert.equal(h.state().standing, "stale", "the recovery line is still owed");
});

test("an unsent recovery line waits for the receiver itself: a silent run inside the grace says nothing", async () => {
  const h = harness({ standing: "stale", toldAtMs: NOW, lastGoodAtMs: NOW - HOUR, badSinceMs: NOW });
  h.sendWorks(false);
  await h.step(1, GOOD);
  h.sendWorks(true);
  assert.equal((await h.step(2, SILENT)).verdict.status, "fresh");
  assert.equal(h.sent.length, 0);
  await h.step(3, GOOD);
  assert.match(h.sent[0], /RECOVERED/);
});

test("the old standing.json loads, and the first good run sends the recovery line", async () => {
  const state = stateFrom('{"standing":"cannot-tell"}\n');
  assert.deepEqual(state, { ...EMPTY_STATE, standing: "cannot-tell" });
  const h = harness(state);
  await h.step(0, GOOD);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0], /RECOVERED/);
  assert.deepEqual(stateFrom("{torn"), EMPTY_STATE);
});

// ---------------------------------------------------------------------------------------------------------
// The ask -- the receiver's exact answer, and everything else.
// ---------------------------------------------------------------------------------------------------------

test("askReceiver: the request is abandoned after 20 s", async () => {
  const original = AbortSignal.timeout;
  const asked: number[] = [];
  AbortSignal.timeout = (ms: number) => { asked.push(ms); return original.call(AbortSignal, ms); };
  try {
    await askReceiver({ fetchImpl: answering(405, "") });
  } finally { AbortSignal.timeout = original; }
  assert.deepEqual(asked, [20_000]);
});

const answering = (status: number, body: string) => (async () => new Response(body, { status })) as typeof fetch;

test("askReceiver: a GET of the public address under a timeout; only 405 `POST only` is the receiver", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const fetchImpl = (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response('{"error":"POST only"}', { status: 405 }); }) as typeof fetch;
  assert.deepEqual(await askReceiver({ fetchImpl }), { kind: "receiver" });
  assert.equal(seen!.url, RECEIVER_URL);
  assert.equal(RECEIVER_URL, "https://agents.tail15a8bb.ts.net/webhook");
  assert.equal(seen!.init.method, undefined, "a GET: the receiver stores nothing for one");
  assert.ok(seen!.init.signal instanceof AbortSignal);
  for (const [status, body] of [[404, '{"error":"POST only"}'], [502, ""], [405, "<html>"], [405, '{"error":"no"}'], [200, "ok"]] as const) {
    const answer = await askReceiver({ fetchImpl: answering(status, body) });
    assert.equal(answer.kind, "other", `${status} ${body}`);
  }
});

test("askReceiver: a timeout and a dead network are no answer, with the reason", async () => {
  const timedOut = (async () => { throw new DOMException("aborted", "TimeoutError"); }) as typeof fetch;
  assert.deepEqual(await askReceiver({ fetchImpl: timedOut }), { kind: "none", reason: `no answer inside ${READ_TIMEOUT_MS / 1000} s` });
  const offline = (async () => { throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }); }) as typeof fetch;
  assert.deepEqual(await askReceiver({ fetchImpl: offline }), { kind: "none", reason: "ENOTFOUND" });
});

// ---------------------------------------------------------------------------------------------------------
// The sender -- no route is loud, and the token never leaves in an error.
// ---------------------------------------------------------------------------------------------------------

const SECRET = "123456:SECRET-TOKEN-VALUE";
const files: Record<string, string> = { "/tok": `${SECRET}\n`, "/chat": "424242\n" };
const env = { A11Y_HEARTBEAT_TELEGRAM_TOKEN_FILE: "/tok", A11Y_HEARTBEAT_TELEGRAM_CHAT_FILE: "/chat" };

test("telegramSender: posts to sendMessage with the chat id and the text", async () => {
  let call: { url: string, body: Record<string, string> } | null = null;
  const fetchImpl = (async (url: string, init: { body: string }) => { call = { url, body: JSON.parse(init.body) }; return { ok: true, status: 200 }; }) as never;
  const result = await telegramSender({ fetchImpl, readFile: (p) => files[p] ?? "", env })("hello");
  assert.deepEqual(result, { ok: true });
  assert.equal(call!.url, `https://api.telegram.org/bot${SECRET}/sendMessage`);
  assert.deepEqual(call!.body, { chat_id: "424242", text: "hello" });
});

// The file the chairman placed is the agents host's own `telegram-chairman`, and its REAL shape is this one (#3851:
// the first install sent the whole object as chat_id and Telegram answered HTTP 400). Numbers here are made up.
const REAL_SHAPE = '{"chatId":424242,"userId":424242,"pairedAt":"2026-10-03T08:15:00.000Z"}';

test("telegramSender: the chairman file in its real JSON shape sends its chatId, not the object", async () => {
  let call: { body: Record<string, unknown> } | null = null;
  const fetchImpl = (async (_url: string, init: { body: string }) => { call = { body: JSON.parse(init.body) }; return { ok: true, status: 200 }; }) as never;
  const readFile = (p: string) => (p === "/chat" ? `${REAL_SHAPE}\n` : files[p] ?? "");
  assert.deepEqual(await telegramSender({ fetchImpl, readFile, env })("hello"), { ok: true });
  assert.deepEqual(call!.body, { chat_id: 424242, text: "hello" });
});

test("telegramSender: JSON with no numeric chatId is `no route` naming the file, and nothing is fetched", async () => {
  const fetchImpl = (async () => { throw new Error("must not fetch"); }) as never;
  for (const bad of ['{"userId":1}', '{"chatId":"424242"}', "{not json", "[1]", "null", '"424242"', "424242abc", "true"]) {
    const readFile = (p: string) => (p === "/chat" ? bad : files[p] ?? "");
    const result = await telegramSender({ fetchImpl, readFile, env })("hello");
    assert.ok(!result.ok && /no route/.test(result.reason) && /\/chat/.test(result.reason), `${bad}: ${JSON.stringify(result)}`);
  }
});

test("chatIdFrom: a bare number still reads, and the real shape reads its chatId", () => {
  assert.deepEqual(chatIdFrom("424242\n"), { ok: true, chatId: "424242" });
  assert.deepEqual(chatIdFrom("-1001234567890"), { ok: true, chatId: "-1001234567890" });
  assert.deepEqual(chatIdFrom(REAL_SHAPE), { ok: true, chatId: 424242 });
  assert.deepEqual(chatIdFrom("  \n"), { ok: true, chatId: "" });
});

test("chatIdFrom: valid JSON that is not an object with a numeric chatId is refused, whatever its first character", () => {
  for (const bad of ["[1]", "null", '"424242"', "true", "42.5e0", '[{"chatId":1}]', "junk", "@channel"]) {
    const result = chatIdFrom(bad);
    assert.ok(!result.ok, `${bad}: ${JSON.stringify(result)}`);
  }
});

test("telegramSender: an absent credential is `no route` naming the file, and nothing is fetched", async () => {
  const fetchImpl = (async () => { throw new Error("must not fetch"); }) as never;
  const result = await telegramSender({ fetchImpl, readFile: () => "", env })("hello");
  assert.ok(!result.ok && /no route/.test(result.reason) && /\/tok/.test(result.reason));
  assert.match(TELEGRAM_TOKEN_FILE, /\/\.config\/a11y-witness\/telegram-bot-token$/);
});

test("telegramSender: neither an HTTP failure nor a thrown error carries the token", async () => {
  const http401 = (async () => ({ ok: false, status: 401 })) as never;
  const thrown = (async (url: string) => { throw Object.assign(new Error(`failed ${url}`), { name: "TimeoutError" }); }) as never;
  for (const fetchImpl of [http401, thrown]) {
    const result = await telegramSender({ fetchImpl, readFile: (p) => files[p] ?? "", env })("hello");
    assert.ok(!result.ok);
    assert.ok(!result.reason.includes(SECRET), `the reason must not carry the token: ${result.reason}`);
  }
});

// ---------------------------------------------------------------------------------------------------------
// The whole CLI with `fetch` replaced and no network: the entry point, the state file and the exit.
// ---------------------------------------------------------------------------------------------------------

// The child runs TypeScript, which plain node does not; `tsx` is the core's, resolved from where this test sits (the lay under the core).
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm")).href;

/** Runs the script where every request answers `status`, over a state file holding `seed`. */
function cli(status: number, seed: Partial<State>) {
  const dir = mkdtempSync(join(tmpdir(), "heartbeat-"));
  const stub = join(dir, "stub-fetch.mjs");
  writeFileSync(stub, `globalThis.fetch = async () => new Response('{"error":"POST only"}', { status: ${status} });\n`);
  writeFileSync(join(dir, "standing.json"), JSON.stringify(seed));
  const result = spawnSync(process.execPath, ["--import", TSX, "--import", pathToFileURL(stub).href, join(HERE, "gate-heartbeat.ts")], {
    encoding: "utf8", timeout: 30_000,
    env: {
      PATH: process.env.PATH, STATE_DIRECTORY: dir, HOME: dir,
      A11Y_HEARTBEAT_TELEGRAM_TOKEN_FILE: join(dir, "absent-token"), A11Y_HEARTBEAT_TELEGRAM_CHAT_FILE: join(dir, "absent-chat"),
    },
  });
  return { dir, result, state: () => stateFrom(readFileSync(join(dir, "standing.json"), "utf8")) };
}

test("CLI: the receiver's answer exits 0, says fresh and records the time", () => {
  const before = Date.now();
  const { dir, result, state } = cli(405, { lastGoodAtMs: Date.now() - HOUR });
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /gate heartbeat: fresh/);
    assert.ok(state().lastGoodAtMs! >= before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CLI: a cannot-tell run exits 1, and with no Telegram route nothing is recorded as told", () => {
  const { dir, result, state } = cli(502, { lastGoodAtMs: Date.now() - 11 * MINUTE });
  try {
    assert.equal(result.status, 1);
    assert.match(result.stdout, /gate heartbeat: cannot-tell \(HTTP 502/);
    assert.match(result.stderr, /no route/);
    assert.equal(state().standing, "none");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CLI: a bad verdict that was already told sends nothing and still fails the unit", () => {
  const { dir, result } = cli(502, { standing: "cannot-tell", toldAtMs: Date.now(), lastGoodAtMs: Date.now() - HOUR });
  try {
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, "", "nothing was sent, so nothing failed to send");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CLI: a fresh run whose recovery line does not leave still fails the unit", () => {
  const { dir, result } = cli(405, { standing: "stale", lastGoodAtMs: Date.now() - HOUR });
  try {
    assert.equal(result.status, 1);
    assert.match(result.stdout, /gate heartbeat: fresh/);
    assert.match(result.stderr, /no route/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------------------------------------
// What ships: the unit, the timer and the playbook.
// ---------------------------------------------------------------------------------------------------------

const text = (path: string) => readFileSync(join(ANSIBLE, path), "utf8");

test("the timer fires every 5 minutes or less (done-when 1)", () => {
  const timer = text("files/a11y-gate-heartbeat.timer");
  const [, count, unit] = timer.match(/^OnUnitActiveSec=(\d+)(min|s)$/m) ?? [];
  assert.ok(count, "OnUnitActiveSec must be present in a form this test reads");
  const minutes = unit === "min" ? Number(count) : Number(count) / 60;
  assert.ok(minutes <= 5, `period ${minutes} min`);
  assert.match(timer, /^Unit=a11y-gate-heartbeat\.service$/m);
});

test("the service says in its header that it does not need the agents host (done-when 3), runs the script, and has a state directory", () => {
  const service = text("files/a11y-gate-heartbeat.service");
  assert.match(service.split("[Service]")[0], /DOES NOT NEED THE AGENTS HOST TO RUN/);
  assert.match(service, /^ExecStart=\/usr\/bin\/node --import \/opt\/a11y-tsx\/node_modules\/tsx\/dist\/esm\/index\.mjs \/root\/control\/src\/gate-heartbeat\.ts$/m);
  assert.match(service, /^StateDirectory=a11y-gate-heartbeat$/m);
  assert.match(service, /^Type=oneshot$/m);
});

test("the service reads nothing from the agents host: no ssh, no agents-host path, in the script or the unit", () => {
  for (const source of [readFileSync(join(HERE, "gate-heartbeat.ts"), "utf8"), text("files/a11y-gate-heartbeat.service")]) {
    const code = source.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*|#)/.test(line)).join("\n");
    assert.ok(!/\bssh\b/i.test(code), "an ssh to a frozen host blocks");
    assert.ok(!/work-tick-completion|\.local\/state\/agent-org/.test(code), "the host is asked over HTTPS, not read from its files");
  }
});

test("the playbook installs both units, and control-unit-drift derives them from it", () => {
  const playbook = text("gate-heartbeat-schedule.yml");
  assert.match(playbook, /a11y-gate-heartbeat\.timer/);
  assert.match(playbook, /a11y-gate-heartbeat\.service/);
  const derived = shippedControlUnits({
    playbooks: () => [playbook], shippedText: (unit) => text(`files/${unit}`),
  });
  assert.ok("shipped" in derived, JSON.stringify(derived));
  assert.deepEqual(Object.keys(derived.shipped).sort(), ["a11y-gate-heartbeat.service", "a11y-gate-heartbeat.timer"]);
});

test("the playbook deletes the token file only after asserting that /root/control has no reader of it (A11-831)", () => {
  const tasks = parse(text("gate-heartbeat-schedule.yml")).at(-1).tasks as Record<string, { argv?: string[]; that?: string[]; state?: string; path?: string }>[];
  const look = tasks.findIndex((t) => t["ansible.builtin.command"]?.argv?.[0] === "grep");
  const guard = tasks.findIndex((t) => t["ansible.builtin.assert"]?.that?.includes("heartbeat_token_readers.rc == 1"));
  const remove = tasks.findIndex((t) => t["ansible.builtin.file"]?.state === "absent");
  assert.ok(look > -1 && guard > look && remove > guard, `${look} ${guard} ${remove}`);
  assert.deepEqual(tasks[look]["ansible.builtin.command"].argv!.slice(3),
    ["/root/control/src/gate-heartbeat.ts", "/root/control/src/fleet-playbook.ts"]);
  assert.equal(tasks[remove]["ansible.builtin.file"].path, "/root/.config/a11y-witness/gh-token");
});
