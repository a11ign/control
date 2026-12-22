// @ts-check
/**
 * An external heartbeat: the control plane asks the agents host whether it answers, and messages the chairman when it has not
 * for ten minutes -- #3851, class fix 1c of the 2026-10-06 host-hang incident (#3846).
 *
 * The agents host hung for 2 h 15 min and nothing noticed, because every watcher this org has runs ON the
 * host that was frozen. **A host that freezes cannot report its own freeze**, so this runs on the control
 * plane and asks over HTTPS, never by ssh to the box it is watching (an ssh to a hung host blocks).
 *
 * ## What it asks, and why that needs no credential (A11-831)
 *
 *   1. READ FROM: `GET` of the agents host's event receiver at its public address (a11ign's `.agent-org/host.json`), which
 *      answers 405 `{"error":"POST only"}`. A program running on that host sends that exact answer, so a frozen host cannot
 *      give it, and a GET stores and logs nothing there. It was a GitHub comment the old gate's tick edited; that tick
 *      stopped at the cutover to atomaut, and the token that read it expired.
 *   2. ROUTE: the control plane's own Telegram route. The credential files are the chairman's to place
 *      (`needs:chairman` on #3851); their paths are named below.
 *
 * ## Three verdicts, and no answer is never `fresh` for long
 *
 *   - `fresh`        the expected answer came now, or at most ten minutes ago (an atomaut update restarts the receiver)
 *   - `stale`        no HTTP answer, and the last good one is older than ten minutes: the host, its network or Funnel
 *   - `cannot-tell`  some other HTTP answer for over ten minutes (the address answers, the receiver does not), or any
 *                    failure when no good answer was ever recorded. **CANNOT_TELL is not "alive"**.
 *
 * ## A failure stays visible
 *
 * The state is kept in `$STATE_DIRECTORY` (systemd's `StateDirectory=`). A bad verdict sends one message, repeats it every
 * 24 hours while it stands, and the first `fresh` after it sends a recovery line. **A message is recorded as told only AFTER
 * the send succeeded**: one that did not leave is retried on the next run. A run whose verdict is `stale` or `cannot-tell`,
 * or whose message did not leave, exits 1, so the unit shows as failed.
 */
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const STALE_AFTER_MS = 10 * 60_000;
export const REMIND_AFTER_MS = 24 * 60 * 60_000;
export const READ_TIMEOUT_MS = 20_000;
export const SEND_TIMEOUT_MS = 20_000;
/** The agents host's event receiver, as `a11ign/.agent-org/host.json` publishes it. */
export const RECEIVER_URL = "https://agents.tail15a8bb.ts.net/webhook";

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_SECOND = 1_000;
const NOT_STANDING = "none";
const RECEIVER_STATUS = 405;
const RECEIVER_ERROR = "POST only";

/**
 * Where the control plane's Telegram credential would live: `root:root 0600`, never
 * in git. PROVISIONAL: #3851 carries `needs:chairman` because a credential is not this row's to mint, and the
 * chairman names the real paths there. Until a file exists at them every run says `no route` and exits 1, which
 * is a failed unit and not a quiet one. Overridable so the paths can move without editing this file.
 */
export const TELEGRAM_TOKEN_FILE = join(homedir(), ".config", "a11y-witness", "telegram-bot-token");
export const TELEGRAM_CHAT_FILE = join(homedir(), ".config", "a11y-witness", "telegram-chairman");

export type Standing = "fresh" | "stale" | "cannot-tell" | typeof NOT_STANDING;
export type BadStanding = "stale" | "cannot-tell";
/** What the address said: the receiver's own answer, some other HTTP answer, or none at all. */
export type Answer = { kind: "receiver" } | { kind: "other"; reason: string } | { kind: "none"; reason: string };
export type Verdict = { status: "fresh"; lastGoodAtMs: number } | { status: BadStanding; lastGoodAtMs: number | null; reason: string };
/** What is kept between runs: what the chairman was last told and when, and since when the answer has been missing. */
export type State = { standing: Standing; toldAtMs: number | null; lastGoodAtMs: number | null; badSinceMs: number | null };

export const EMPTY_STATE: State = { standing: NOT_STANDING, toldAtMs: null, lastGoodAtMs: null, badSinceMs: null };

/** One `GET` under a hard timeout. Every way it can fail is an answer, never a throw. */
export async function askReceiver({ fetchImpl = fetch }: { fetchImpl?: typeof fetch } = {}): Promise<Answer> {
  let response: Response;
  try {
    response = await fetchImpl(RECEIVER_URL, { redirect: "manual", signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
  } catch (error) {
    const { name, cause } = error as Error & { cause?: { code?: string } };
    return { kind: "none", reason: name === "TimeoutError" ? `no answer inside ${READ_TIMEOUT_MS / MS_PER_SECOND} s` : cause?.code ?? name };
  }
  if (response.status === RECEIVER_STATUS && await bodyError(response) === RECEIVER_ERROR) return { kind: "receiver" };
  return { kind: "other", reason: `HTTP ${response.status}, not the receiver's answer` };
}

/** The `error` field of a JSON body; a body that never arrives or is not JSON has none. */
async function bodyError(response: Response): Promise<unknown> {
  try {
    return (await response.json())?.error;
  } catch {
    return undefined;
  }
}

export function judge(answer: Answer, lastGoodAtMs: number | null, nowMs: number): Verdict {
  if (answer.kind === "receiver") return { status: "fresh", lastGoodAtMs: nowMs };
  if (lastGoodAtMs === null) return { status: "cannot-tell", lastGoodAtMs, reason: `${answer.reason}; no good answer was ever recorded` };
  if (nowMs - lastGoodAtMs <= STALE_AFTER_MS) return { status: "fresh", lastGoodAtMs };
  return { status: answer.kind === "none" ? "stale" : "cannot-tell", lastGoodAtMs, reason: answer.reason };
}

function duration(ms: number): string {
  if (ms < MS_PER_MINUTE) return `${Math.round(ms / MS_PER_SECOND)} s`;
  return ms < MS_PER_HOUR ? `${Math.round(ms / MS_PER_MINUTE)} min` : `${Math.round(ms / MS_PER_HOUR)} h`;
}

/** Since the last good answer, or since the first bad run when none was ever recorded. */
function lasted(verdict: Verdict, badSinceMs: number, nowMs: number): string {
  if (verdict.lastGoodAtMs === null) return `No good answer since ${new Date(badSinceMs).toISOString()} (${duration(nowMs - badSinceMs)}).`;
  return `The last good answer was ${duration(nowMs - verdict.lastGoodAtMs)} ago (${new Date(verdict.lastGoodAtMs).toISOString()}).`;
}

/** The message this run owes the chairman, or null when there is nothing to say yet. */
export function messageFor(state: State, verdict: Verdict, nowMs: number): { text: string; standing: Standing } | null {
  if (verdict.status === "fresh") {
    // Inside the ten-minute grace this run heard nothing from the receiver, so it cannot say the host answers again.
    if (state.standing === NOT_STANDING || verdict.lastGoodAtMs < nowMs) return null;
    return { standing: NOT_STANDING, text: "Gate heartbeat RECOVERED: the agents host answers again." };
  }
  if (verdict.status === state.standing && state.toldAtMs !== null && nowMs - state.toldAtMs < REMIND_AFTER_MS) return null;
  const since = lasted(verdict, state.badSinceMs ?? nowMs, nowMs);
  if (verdict.status === "stale") {
    return { standing: "stale", text: `Gate heartbeat STALE: the agents host does not answer (${verdict.reason}). ${since} The host may be frozen, or its network or Funnel may be down.` };
  }
  return { standing: "cannot-tell", text: `Gate heartbeat CANNOT TELL: the agents host's receiver does not answer (${verdict.reason}). ${since} This is not "alive".` };
}

/** One run: ask, judge, and message when one is owed. Every effect is injected. */
export async function run({ now, ask, send, loadState, saveState }: {
        now: () => number; ask: () => Promise<Answer>; send: (text: string) => Promise<{ ok: true; } | { ok: false; reason: string; }>;
        loadState: () => State; saveState: (s: State) => void;
    }): Promise<{ verdict: Verdict; sent: string | null; failure: string | null; }> {
  const answer = await ask();
  const state = loadState();
  const nowMs = now();
  const verdict = judge(answer, state.lastGoodAtMs, nowMs);
  const observed: State = { ...state, lastGoodAtMs: verdict.lastGoodAtMs, badSinceMs: verdict.status === "fresh" ? null : state.badSinceMs ?? nowMs };
  const message = messageFor(observed, verdict, nowMs);
  if (!message) {
    saveState(observed);
    return { verdict, sent: null, failure: null };
  }
  const sent = await send(message.text);
  saveState(sent.ok ? { ...observed, standing: message.standing, toldAtMs: nowMs } : observed);
  if (!sent.ok) return { verdict, sent: null, failure: `message not sent, will retry next run: ${sent.reason}` };
  return { verdict, sent: message.text, failure: null };
}

function readOptionalFile(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    // ABSENT IS AN ANSWER, reported by the caller by name; any other failure is a real one and rethrown.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw new Error(`could not read ${path}`, { cause: error });
  }
}

/**
 * The chat id in the chairman's file. The file the chairman places is the agents host's own
 * `telegram-chairman`, which is `{"chatId":<n>,"userId":<n>,"pairedAt":"<iso>"}` (agent-org reads `.chatId` from it),
 * not a bare number: the first install sent that whole object as `chat_id` and Telegram answered HTTP 400 (#3851).
 * A bare integer still reads, so a hand-placed file works; every other text, JSON or not, that carries no usable
 * `chatId` (an array, `null`, a JSON string, junk) is a refusal that names the file, never a guess at what the chairman meant.
 *
 * @param {string} raw the file's text
 */
export function chatIdFrom(raw: string): { ok: true; chatId: string | number; } | { ok: false; reason: string; } {
  const text = raw.trim();
  if (text === "" || /^-?\d+$/.test(text)) return { ok: true, chatId: text };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "the chairman file is neither a bare chat id nor JSON" };
  }
  const chatId = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.chatId : undefined;
  return typeof chatId === "number" && Number.isSafeInteger(chatId)
    ? { ok: true, chatId } : { ok: false, reason: "the chairman file is JSON with no numeric `chatId`" };
}

/**
 * Telegram's `sendMessage`, under a hard timeout. The token is in the URL Telegram requires, so NO error text
 * here is built from the URL: a failure names the status or the error class and nothing else.
 */
export function telegramSender({ fetchImpl = fetch, readFile = readOptionalFile, env = process.env }: { fetchImpl?: typeof fetch; readFile?: (path: string) => string; env?: NodeJS.ProcessEnv; } = {}): (text: string) => Promise<{ ok: true; } | { ok: false; reason: string; }> {
  const tokenFile = env.A11Y_HEARTBEAT_TELEGRAM_TOKEN_FILE || TELEGRAM_TOKEN_FILE;
  const chatFile = env.A11Y_HEARTBEAT_TELEGRAM_CHAT_FILE || TELEGRAM_CHAT_FILE;
  return async (text) => {
    const token = readFile(tokenFile).trim();
    const chat = chatIdFrom(readFile(chatFile));
    if (!token || (chat.ok && !chat.chatId)) return { ok: false, reason: `no route: ${!token ? tokenFile : chatFile} is absent or empty (the chairman places it, #3851)` };
    if (!chat.ok) return { ok: false, reason: `no route: ${chatFile}: ${chat.reason}` };
    const chatId = chat.chatId;
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }), signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      return response.ok ? { ok: true } : { ok: false, reason: `Telegram answered HTTP ${response.status}` };
    } catch (error) {
      return { ok: false, reason: `Telegram did not answer (${(error as Error).name})` };
    }
  };
}

/** @returns {string} the state file, under systemd's `StateDirectory=` (`$STATE_DIRECTORY`). */
function statePath(): string {
  return join(process.env.STATE_DIRECTORY || join(homedir(), ".local", "state", "a11y-gate-heartbeat"), "standing.json");
}

/** The state a file's text holds. A field it lacks or garbles is as if never recorded, so an older file of `{standing}` alone loads. */
export function stateFrom(raw: string): State {
  if (!raw) return EMPTY_STATE;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    // A torn file must not become silence about an outage: say so, and re-tell the chairman rather than skip.
    console.error(`standing file unreadable, treated as nothing told: ${(error as Error).message}`);
    return EMPTY_STATE;
  }
  const time = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  return {
    standing: parsed?.standing === "stale" || parsed?.standing === "cannot-tell" ? parsed.standing : NOT_STANDING,
    toldAtMs: time(parsed?.toldAtMs), lastGoodAtMs: time(parsed?.lastGoodAtMs), badSinceMs: time(parsed?.badSinceMs),
  };
}

function saveState(state: State) {
  const path = statePath();
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(state)}\n`);
  renameSync(`${path}.tmp`, path);
}

async function main() {
  const result = await run({ now: Date.now, ask: askReceiver, send: telegramSender(), loadState: () => stateFrom(readOptionalFile(statePath())), saveState });
  const { verdict } = result;
  const detail = verdict.status === "fresh" ? `last good answer ${duration(Date.now() - verdict.lastGoodAtMs)} ago` : verdict.reason;
  console.log(`gate heartbeat: ${verdict.status} (${detail})${result.sent ? " -- chairman messaged" : ""}`);
  if (result.failure) console.error(result.failure);
  if (result.failure || verdict.status !== "fresh") process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) await main();
