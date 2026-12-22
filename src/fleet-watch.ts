// @ts-check
/**
 * A worker stuck non-`ready` is invisible to every cause in this org -- #1815. `fleet:status` reports it
 * perfectly (`stateOf`, `fleet-status.ts`); nothing reads it except a human typing the command. Three
 * real workers sat WARMING for hours to days -- `a11y-worker-4` (4.9 days), `a11y-worker-10` (4.6 days),
 * `a11y-worker-3` (same day) -- with nine healthy workers idle behind each, cleared only when someone
 * happened to run `fleet:status` by hand and noticed.
 *
 * `lab-watch.ts` already solved the identical shape one subsystem over: "nothing reads `lab-status.yml`
 * on a schedule" became a script the host schedules (`agent-practices.md`'s "no standing cron" rule,
 * already applied once to `work:tick`), never a session-held `CronCreate`. This follows the same shape --
 * `--post` is the only way this ever writes anywhere; run with no flag it only reports what it would say.
 *
 * ## The one thing `lab-watch.ts` did not need: memory between runs
 *
 * `lab-status.yml` reports a unit's OWN `activeEnterTimestamp` -- systemd remembers since-when for free.
 * `fleet:status` has no such field: `stateOf` answers `warming`/`ready`/`busy`/`unreachable` for RIGHT
 * NOW, never since when. A scheduled script is a fresh process every run, with no memory of the last one
 * -- so "how long has this worker been stuck" cannot be read off one snapshot alone. `readState`/
 * `writeState` below are that memory, kept in the smallest form that answers the question: one
 * first-seen timestamp per non-ready worker, in `runs/` (gitignored, already the home of the board
 * snapshots `row-claim.mjs` writes for the identical local-scratch reason).
 *
 * A worker that recovers is DROPPED from the state, not marked resolved -- `.claude/rules/
 * agent-practices.md`'s "a waiting condition is DATA, not a sentence": clearing itself the moment the
 * condition clears is the whole point, and it is why `advance` below has no code path that writes
 * anything for a `ready` or `busy` row.
 *
 * ## `unreachable` is the resting state, not a fault signal (#3023)
 *
 * Off is the fleet's normal state (`wake.yml`; `fleet:auto-off` powers it down on purpose), and `/health`
 * cannot tell a powered-off box from a dead one (`fleet:status`, #918) -- the auto-off stamp lives on the
 * control host, which this watch does not read. So an unreachable worker is never counted: 73 hourly posts
 * on #928 read a deliberately-off fleet as broken. A box that is genuinely dead is found when a capture
 * window wakes it and it does not return (`fleet:wake`, which tells `needs:chairman`).
 *
 * ## A box off the fleet's build or display mode, before capture day (#4447, under #4405)
 *
 * The first anyone heard that a box was on another Windows build or display mode was the capture that refused it.
 * This reads the two fields off the drift `fleetStatus` already computes (`mismatches` for `displayMode`,
 * `reportedOnly` for `windowsBuild`, each with the reporting guests' values keyed by URL) and names the odd box.
 * "The fleet's value" is the MODAL one among reachable boxes: a tie (which is what fewer than three disagreeing boxes always
 * are) has no fleet value to be off from, so it raises `fleet-split: <values>` rather than naming one nobody holds.
 *
 * Its first-seen ledger is a SIBLING file (`DEFAULT_OFF_FLEET_STATE_PATH`), not `fleet-watch-state.json`: agent-org's
 * `readFleetRoster` reads every key of that file as a non-ready WORKER NAME, so a key like `a11y-worker-3: build ...`
 * would read as a down worker. The shape and the clearing are the same: an entry for a box that returned to the fleet's
 * value is DROPPED. An unreachable box is the resting state (#3023): never counted, and its entries are carried
 * unchanged rather than dropped, so a box that sleeps odd and wakes odd is not announced a second time.
 *
 * ## A control-plane unit that runs other text than the repository ships (#4714, class repeat of #3852)
 *
 * The installed unit is the program, and `control-unit-drift` is the reading that says which text it is: it had
 * no caller on a clock, so an `a11y-fleet-auto-off.service` still naming `lay-layer.mjs` failed 316 ticks behind a
 * `-`-prefixed pre-step before anyone typed the command. The hourly tick now takes that reading. `differs` and
 * `missing-on-host` are ATTENTION, one `unit-drift: <unit> <kind>` line each, in the off-fleet ledger (so a line is
 * posted once and clears when the unit is re-installed). `not-shipped` is printed and never raised
 * (`ATTENTION_KINDS`). A host that could not be read is `CANNOT_TELL`: said on stderr, the ledger's drift lines carried
 * (an unread host is not a unit that was re-installed), and the exit is `CANNOT_ASK` unless something else is
 * ATTENTION -- never QUIET, which is the reading this exists to end.
 *
 * ## A fleet lock that died holding the fleet awake (#4405 item 2, #5019)
 *
 * A fleet operation's lock (`fleet-lock.ts`) keeps the boxes awake until its `expiresAt`. A lock whose operation never ENDED and
 * whose expiry has passed is a run that crashed, so `fleet-lock: <operation> stale since <time>` is one line in the same ledger,
 * posted once and dropped when the lock is `none` or taken afresh. An ENDED lock raises nothing: letting go after the grace is its
 * design. A lock that cannot be read is `fleet-lock: unreadable`, never quiet.
 *
 * ## An install server that serves a stale copy (A11-827)
 *
 * A new box fetches its bootstrap and the pins manifest from the control plane's port 8099, and the copy served there was found four months old with no
 * manifest in it. The tick asks the port (`install-server-drift`): one `install-server: <file> <kind>` line each, in the same ledger, posted once and
 * dropped when the file matches again. `CANNOT_TELL` is said on stderr, carries the standing lines and makes a quiet tick `CANNOT_ASK`.
 */
import { readFileSync, writeFileSync, renameSync, openSync, closeSync, rmSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fleetStatus } from "./fleet-status.ts";
import { parseEdgePin } from "./fleet-pins.ts";
import { DEPLOY_PINS_PATH } from "./layer-pins.ts";
import { sshToControlPlane } from "./control-plane-fleet.ts";
import { CONTROL_PLANE_CHECKOUT } from "./control-plane-checkout.ts";
import { FLEET_DRIFT_PATH } from "./fleet-drift.ts";
import { readFleetLock, type FleetLockReading } from "./fleet-lock.ts";
import {
  fleetBuildIncidentTick, ghIncidentDeps, readOnlyIncidentDeps, incidentFiledBody, NO_INCIDENT_TICK, type BuildIncidentTick, type BuildStatus,
} from "./fleet-build-incident.ts";
import {
  ATTENTION_KINDS, KIND, VERDICT, checkoutSource, controlUnitDrift, readControlHost, type Reading,
} from "./control-unit-drift.ts";
import { installServerDrift, liveReaders, type InstallServerReading, type Readers } from "./install-server-drift.ts";

export const ORG_READING_ISSUE = 928;

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

/**
 * Warm-up itself retries `MAX_WARM_ATTEMPTS` (3) times, `WARM_RETRY_COOLDOWN_MS` (30 s) apart --
 * `server.mjs` -- so a threshold an order of magnitude above that clears every normal boot. Still an
 * order of magnitude below the shortest real incident this row measured (hours), so it catches all
 * three. Tunable with `--threshold-ms=`.
 */
export const DEFAULT_THRESHOLD_MS = 10 * MS_PER_MINUTE;

export const DEFAULT_STATE_PATH = "runs/fleet-watch-state.json";

/** Beside the two state files it sits with (#2979): `fleet-watch-state.json` and `fleet-auto-off-state.json`. */
/** Written by `fleet-auto-off.ts`; here so the path is one fact and the import points only one way. */
export const AUTO_OFF_STATE_PATH = "runs/fleet-auto-off-state.json";

/**
 * Where this watch mirrors what it read of `AUTO_OFF_STATE_PATH` on the control plane, for `org-health` on the agents
 * host (a11ign/agent-org#311 reads this same string). The agents host's own copy of the state path is a leftover that
 * reads CLEAR through a standing refusal, and the tick may not ssh (#3566), so the one reader that reaches the record
 * leaves it where the tick can read it (#3860, incident #3846).
 */
export const AUTO_OFF_MIRROR_PATH = "runs/fleet-auto-off-mirror.json";

/**
 * Where this watch mirrors the hourly drift record (`runs/fleet-drift.json` on the control plane, written by `fleet-drift.ts --record`), for the chairman's
 * announcement channel: agent-org's `incident:fleet-drift` reads this string from the agents host, where the record is not. The same arrangement as
 * `AUTO_OFF_MIRROR_PATH`, and for the same reason (the tick may not ssh, #3566). A11-205, docs/adr/0001.
 */
export const FLEET_DRIFT_MIRROR_PATH = "runs/fleet-drift-mirror.json";

export const DEFAULT_CAPTURES_STATE_PATH = "runs/fleet-captures-state.json";

/** First-seen ledger of the off-fleet lines already posted. Not `DEFAULT_STATE_PATH`: see the header. */
export const DEFAULT_OFF_FLEET_STATE_PATH = "runs/fleet-off-fleet-state.json";

const CAPTURE_WINDOW_MS = HOURS_PER_DAY * MINUTES_PER_HOUR * MS_PER_MINUTE;

/** Exit codes are the contract: 0 nothing needs attention, 1 something does, 2 could not ask. */
export const EXIT = { QUIET: 0, ATTENTION: 1, CANNOT_ASK: 2 };

export type FleetRow = {name: string, url?: string, state: string, captures?: number|null, uptimeMinutes?: number|null, readiness?: {reason?: string|null}|null};
export type SinceState = Record<string, number>;

/** One field the guests disagree about, as `fleetConsistency` reports it: `values` is keyed by the guest's URL. */
export type Drift = {field: string, values: Record<string, unknown>};
export type StatusReader = () => Promise<{rows: FleetRow[], mismatches?: Drift[], reportedOnly?: Drift[], parked?: {box: string}[]}>;
/**
 * `watch` only ever reads `.rows` off whatever `fleetStatus` returns, so it is typed against exactly
 * that -- not `typeof fleetStatus` -- which is what lets a fixture return `{rows: [...]}` alone rather
 * than every other field the real function happens to also produce.
 */

/**
 * The persisted "non-ready since" state. A missing or corrupt file reads as EMPTY, never as a crash --
 * the first tick after this ships, and any tick after the file is hand-deleted, must not take the
 * watcher itself down over its own bookkeeping. The same "absent is not a failure" contract
 * `desktop-prepare.mjs`'s caches already carry, one layer over.
 */
export function readState(path: string, read: (path: string, encoding: "utf8") => string = readFileSync): SinceState {
  try {
    const parsed = JSON.parse(read(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeState(path: string, state: SinceState, write: (path: string, data: string) => void = writeFileSync) {
  write(path, `${JSON.stringify(state, null, 2)}\n`);
}

/** Not a fault signal: `ready` is fine, `busy` is occupied, and `unreachable` is the fleet's resting state. */
const RESTING_OR_OCCUPIED = new Set(["ready", "busy", "unreachable"]);

/**
 * One tick's worth of the ledger. A worker that ANSWERS and is not `ready` (and not merely `busy` --
 * occupied is not stuck) keeps its EXISTING first-seen timestamp if it has one, or gets `now` if this is the
 * first tick it was seen so. A worker that recovered is absent from the result entirely: it clears itself the
 * moment `fleet:status` next reports it `ready`, never lingering as a resolved entry to prune.
 *
 * `unreachable` is absent too, and here rather than only in `overdue`: the ledger keeps `since` across state
 * changes, so a box that wakes `warming` after two days off would otherwise arrive already "warming for 2d"
 * and fire the fault #1815 exists for on a healthy cold start (#3023).
 */
export function advance(rows: FleetRow[], previous: SinceState, now: number): SinceState {
  const next: SinceState = {};
  for (const row of rows) {
    if (RESTING_OR_OCCUPIED.has(row.state)) continue;
    next[row.name] = previous[row.name] ?? now;
  }
  return next;
}

export type Rise = {at: number, by: number};
export type WorkerCaptures = {captures: number, seenAt: number, lastRoseAt: number|null, rises: Rise[]};
/** One hourly tick's sampling (#5016): which boxes answered, and which of those did work since the tick before. */
export type UseTick = {at: number, awake: string[], worked: string[]};
/** `ticks` and `usePostedOn` are absent from a file written before the use reading existed, and that file still reads. */
export type CapturesState = {since: number, workers: Record<string, WorkerCaptures>, ticks?: UseTick[], usePostedOn?: string, useReservedAt?: number, useReservedBy?: number};
export type CaptureTimes = {captures24h: number, lastCaptureAt: number|null, observedSince: number};
/**
 * ## When did the fleet last capture? (#2979, found by #2937)
 *
 * A worker's `/health` `captures` is a count since the worker BOOTED, with no time on it, so "is the fleet
 * idle while work waits" cannot be read off one snapshot -- the same missing-memory problem the non-ready
 * ledger above solves, for a different question. This is that memory: per worker, the last count seen, when
 * it was seen, when it last ROSE, and each rise inside the window.
 */

const isNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value);

function isWorkerCaptures(worker: Partial<WorkerCaptures> | null | undefined): worker is WorkerCaptures {
  if (!worker) return false;
  return isNumber(worker.captures) && isNumber(worker.seenAt)
    && (worker.lastRoseAt === null || isNumber(worker.lastRoseAt))
    && Array.isArray(worker.rises)
    && worker.rises.every((rise) => Boolean(rise) && isNumber(rise.at) && isNumber(rise.by));
}

/**
 * The persisted capture times. UNLIKE `readState`, a missing or corrupt file reads as `null`, not as empty:
 * an empty ledger answers "zero captures in 24 h", which is a claim about the fleet, and a file nobody could
 * read makes no such claim. One bad worker entry makes the whole file `null` for the same reason.
 */
export function readCapturesState(path: string, read: (path: string, encoding: "utf8") => string = readFileSync): CapturesState | null {
  try {
    const parsed = JSON.parse(read(path, "utf8"));
    const workers = parsed?.workers;
    const wellFormed = isNumber(parsed?.since) && Boolean(workers) && typeof workers === "object"
      && !Array.isArray(workers) && Object.values(workers as Record<string, WorkerCaptures>).every(isWorkerCaptures);
    return wellFormed ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Replace a file whole or not at all. Two processes write the capture ledger (this watch hourly,
 * `fleet-auto-off.ts` every tick, #3208), and a reader landing inside `writeFileSync`'s truncate-then-write
 * sees a half file, which `readCapturesState` reads as `null` and the next write turns into a fresh ledger
 * whose `since` starts over. A rename within one directory is atomic, so no reader sees anything between.
 * The rename does not stop two read-modify-writes interleaving; `withFileLock` does.
 */
function replaceFile(path: string, data: string) {
  const staging = `${path}.${process.pid}.tmp`;
  writeFileSync(staging, data);
  renameSync(staging, path);
}

/** A lock held longer than this belongs to a writer that died: the critical section is a read and a rename. */
const LOCK_STALE_MS = 2000;
const LOCK_RETRY_MS = 5;

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** A lock that vanished between the failed create and this look is not stale; the next create decides. */
function lockIsStale(lock: string) {
  try {
    return Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

function acquire(lock: string) {
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    if (lockIsStale(lock)) rmSync(lock, { force: true });
    else sleep(LOCK_RETRY_MS);
  }
}

/**
 * Run `fn` holding an exclusive lock file beside `path`, so the hourly watch and the 10 s auto-off tick cannot
 * both read state S and rename S+A and S+B over each other, which drops A (#3208: A may be the last reading a
 * worker ever gives). Creation with `wx` is atomic. A lock older than `LOCK_STALE_MS` is taken to be a dead
 * writer's and broken; two processes breaking the same stale lock at once can both proceed, which needs a
 * crash inside the critical section first.
 *
 * @template T
 * @param {string} path
 * @param {() => T} fn
 * @returns {T}
 */
export function withFileLock<T>(path: string, fn: () => T): T {
  const lock = `${path}.lock`;
  acquire(lock);
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/**
 * A test double has no file to lock, so an injected writer runs `fn` bare.
 */
const unlocked: typeof withFileLock = (_path, fn) => fn();

export function writeCapturesState(path: string, state: CapturesState, write: (path: string, data: string) => void = replaceFile) {
  write(path, `${JSON.stringify(state, null, 2)}\n`);
}

/**
 * The worker's name without its address. `fleetStatus` names a row `<inventory name>  <address>`, and a
 * worker woken by `wake.yml` can come back at a new address -- keyed whole it was a NEW worker and started at
 * a baseline again, losing what it did first (#3205). A worker the inventory does not name is its address.
 */
export function workerKey(name: string) {
  return name.split("  ")[0];
}

function latest(a: number | null, b: number | null) {
  return a === null || b === null ? (a ?? b) : Math.max(a, b);
}

/**
 * Two entries for one worker (a ledger written when the key still carried the address, or after it moved):
 * the later reading's count, every rise of both, so a rename loses nothing the ledger already knew.
 */
function mergeEntries(one: WorkerCaptures, other: WorkerCaptures): WorkerCaptures {
  const [older, newer] = one.seenAt <= other.seenAt ? [one, other] : [other, one];
  const rises = [...older.rises, ...newer.rises].sort((a, b) => a.at - b.at);
  return { ...newer, lastRoseAt: latest(older.lastRoseAt, newer.lastRoseAt), rises };
}

function byWorkerKey(workers: Record<string, WorkerCaptures>): Record<string, WorkerCaptures> {
  const merged: Record<string, WorkerCaptures> = {};
  for (const [name, entry] of Object.entries(workers)) {
    const key = workerKey(name);
    merged[key] = merged[key] ? mergeEntries(merged[key], entry) : entry;
  }
  return merged;
}

/**
 * How many captures a reading adds that the ledger has not counted. What the poll sees is a COUNT since
 * boot, so three things move it without a plain rise (#3205):
 *
 * - A count that FELL is a restart: the worker booted and counts from zero, and every capture it holds was
 *   taken since the last reading. Discarding them discarded exactly the work done between boot and the poll.
 * - A worker whose UPTIME is shorter than the time since the last reading booted in between, so its whole
 *   count is new even when it did not fall (it may have restarted and passed the old number).
 * - FIRST SIGHT counts only when the uptime says it booted after the ledger began: then every capture was
 *   taken inside the ledger. A longer uptime (or none: a row without `uptimeMinutes`) predates the ledger
 *   and is a baseline, so the first poll of a new ledger over a fleet that has run for weeks cannot read as
 *   a day of captures -- `since` equals `now` there, and no uptime is shorter than zero.
 */
function newCaptures(previous: WorkerCaptures | undefined, { captures, uptimeMs }: { captures: number; uptimeMs: number | null; }, { now, since }: { now: number; since: number; }) {
  const bootedSince = (at: number) => uptimeMs !== null && uptimeMs < now - at;
  if (!previous) return bootedSince(since) ? captures : 0;
  const restarted = captures < previous.captures || bootedSince(previous.seenAt);
  return restarted ? captures : captures - previous.captures;
}

/**
 * One worker's entry after one reading. New captures record the time they were seen (the poll's own clock:
 * they happened somewhere since the last reading).
 */
function advanceWorker(previous: WorkerCaptures | undefined, reading: { captures: number; uptimeMs: number | null; }, when: { now: number; since: number; }): WorkerCaptures {
  const { now } = when;
  const rises = (previous?.rises ?? []).filter((rise) => now - rise.at < CAPTURE_WINDOW_MS);
  const by = newCaptures(previous, reading, when);
  if (by > 0) {
    return { captures: reading.captures, seenAt: now, lastRoseAt: now, rises: [...rises, { at: now, by }] };
  }
  return { captures: reading.captures, seenAt: now, lastRoseAt: previous?.lastRoseAt ?? null, rises };
}

/**
 * One tick's worth of the capture ledger. `previous: null` (nothing readable) starts a fresh ledger, whose
 * `since` is what lets a reader tell "no captures in 24 h" from "watched for a minute". A worker with no
 * count this tick (unreachable) is not a reading: its last entry stays exactly as it was, so a box that was
 * off and comes back with a higher count is a rise, and with a lower one a restart.
 */
export function advanceCaptures(rows: FleetRow[], previous: CapturesState | null, now: number): CapturesState {
  const base = previous ?? { since: now, workers: {} };
  const known = byWorkerKey(base.workers);
  const workers = { ...known };
  for (const row of rows) {
    if (!isNumber(row.captures)) continue;
    const captures = (row.captures as number);
    const uptimeMs = isNumber(row.uptimeMinutes) ? (row.uptimeMinutes as number) * MS_PER_MINUTE : null;
    const reading = { captures, uptimeMs };
    const key = workerKey(row.name);
    workers[key] = advanceWorker(known[key], reading, { now, since: base.since });
  }
  return { ...base, workers };
}

/**
 * The two fields the gate asks for: captures across the fleet in the 24 h before `now`, and the latest
 * time any worker's count rose (however long ago -- it is what answers "idle since when"). `null` for an
 * unreadable ledger, never zero. `observedSince` rides along so a zero from a ledger started a minute ago
 * is not mistaken for a day of idleness.
 */
export function captureTimes(state: CapturesState | null, now: number): CaptureTimes | null {
  if (!state) return null;
  const workers = Object.values(state.workers);
  const captures24h = workers.flatMap((worker) => worker.rises)
    .filter((rise) => now - rise.at < CAPTURE_WINDOW_MS)
    .reduce((sum, rise) => sum + rise.by, 0);
  const rose = workers.flatMap((worker) => (worker.lastRoseAt === null ? [] : [worker.lastRoseAt]));
  return { captures24h, lastCaptureAt: rose.length ? Math.max(...rose) : null, observedSince: state.since };
}

export function readCaptureTimes(path: string, now: number, read: (path: string, encoding: "utf8") => string = readFileSync): CaptureTimes | null {
  return captureTimes(readCapturesState(path, read), now);
}

const USE_TICK_KEEP_MS = 2 * CAPTURE_WINDOW_MS;
/** Under this many ticks in 24 h a share would be a number about a gap in the watching, so none is given. */
export const MIN_USE_TICKS = 20;

const isUseTick = (tick: Partial<UseTick> | null | undefined): tick is UseTick =>
  Boolean(tick) && isNumber(tick?.at) && Array.isArray(tick?.awake) && Array.isArray(tick?.worked);

/** The ticks a file holds; a malformed entry is dropped rather than refusing the ledger (the rises are still good). */
const ticksOf = (state: CapturesState | null): UseTick[] => (Array.isArray(state?.ticks) ? state.ticks.filter(isUseTick) : []);

/**
 * Record this tick's sampling. AWAKE is a box that answered (`state` is not `unreachable`, the resting state,
 * #3023); WORKED is an awake box that reads `busy` or whose capture count rose since the previous tick. A rise
 * is read from the ledger's own rises, so one `fleet-auto-off.ts` saw between two ticks still counts. Only the
 * hourly tick calls this, which is why the share is an hourly sampling.
 */
export function withUseTick(state: CapturesState, rows: FleetRow[], now: number): CapturesState {
  const kept = ticksOf(state).filter((tick) => now - tick.at < USE_TICK_KEEP_MS && tick.at < now);
  const since = kept.length ? kept[kept.length - 1].at : now - 1;
  const rose = (key: string) => (state.workers[key]?.rises ?? []).some((rise) => rise.at > since && rise.at <= now);
  const awakeRows = rows.filter((row) => row.state !== "unreachable");
  const worked = awakeRows.filter((row) => row.state === "busy" || rose(workerKey(row.name)));
  const tick: UseTick = { at: now, awake: awakeRows.map((row) => workerKey(row.name)), worked: worked.map((row) => workerKey(row.name)) };
  return { ...state, ticks: [...kept, tick] };
}

/** `advanceCaptures` plus this tick's sampling, under the same lock `recordCaptures` takes. */
export function recordFleetTick(rows: FleetRow[], { path, at, read, write, lock = write ? unlocked : withFileLock }: {
        path: string; at: number; read?: typeof readFileSync; write?: typeof writeFileSync; lock?: typeof withFileLock;
    }) {
  lock(path, () => writeCapturesState(path, withUseTick(advanceCaptures(rows, readCapturesState(path, read), at), rows, at), write));
}

export type UseRow = {box: string, captures: number, awakeTicks: number, workedTicks: number};
export type UseReading =
  | {kind: "reading", boxes: UseRow[], observedTicks: number, awakeTicks: number, workedTicks: number, share: number | null}
  | {kind: "unknown", observedTicks: number, since: number};

/**
 * The fleet's use over the 24 h before `now`: captures per box (from the ledger's rises), box-ticks awake,
 * box-ticks worked, and worked/awake. Fewer than `MIN_USE_TICKS` observed ticks is `unknown`, never a share,
 * and a share with no awake box-tick is `null`: nothing was awake to be used, which is not 0% of something.
 */
export function useReading(state: CapturesState | null, now: number): UseReading {
  const ticks = ticksOf(state).filter((tick) => now - tick.at < CAPTURE_WINDOW_MS && tick.at <= now);
  if (!state || ticks.length < MIN_USE_TICKS) {
    return { kind: "unknown", observedTicks: ticks.length, since: ticks.length ? Math.min(...ticks.map((tick) => tick.at)) : (state?.since ?? now) };
  }
  const captures = (box: string) => (state.workers[box]?.rises ?? [])
    .filter((rise) => now - rise.at < CAPTURE_WINDOW_MS).reduce((sum, rise) => sum + rise.by, 0);
  const count = (field: "awake" | "worked", box: string) => ticks.filter((tick) => tick[field].includes(box)).length;
  const names = [...new Set([...Object.keys(state.workers), ...ticks.flatMap((tick) => tick.awake)])].sort();
  const boxes = names.map((box) => ({ box, captures: captures(box), awakeTicks: count("awake", box), workedTicks: count("worked", box) }));
  const awakeTicks = boxes.reduce((sum, row) => sum + row.awakeTicks, 0);
  const workedTicks = boxes.reduce((sum, row) => sum + row.workedTicks, 0);
  return { kind: "reading", boxes, observedTicks: ticks.length, awakeTicks, workedTicks, share: awakeTicks ? workedTicks / awakeTicks : null };
}

const utcDay = (at: number) => new Date(at).toISOString().slice(0, "YYYY-MM-DD".length);
const PERCENT = 100;

/** The `### Fleet use, <date>` comment: one table and one summary line, with the sampling said (hourly, not continuous). */
export function useBody(reading: UseReading, now: number): string {
  const head = `### Fleet use, ${utcDay(now)}`;
  if (reading.kind === "unknown") {
    return `${head}\n\nunknown: observed ${reading.observedTicks} ticks since ${new Date(reading.since).toISOString()} (a share needs ${MIN_USE_TICKS} in 24 h).`;
  }
  const rows = reading.boxes.map((row) => `| ${row.box} | ${row.captures} | ${row.awakeTicks} | ${row.workedTicks} |`);
  const share = reading.share === null ? "no box answered at any tick, so there is no share" : `${(reading.share * PERCENT).toFixed(0)}% of awake box-hours did work`;
  const total = reading.boxes.reduce((sum, row) => sum + row.captures, 0);
  return [head, "", "| box | captures | awake ticks | worked ticks |", "|---|---|---|---|", ...rows, "",
    `**${total} captures; ${share}** (${reading.workedTicks} of ${reading.awakeTicks} awake box-ticks).`,
    `Sampled at the hourly tick, ${reading.observedTicks} ticks in the last 24 h: awake = answered; worked = busy or its count rose since the last tick.`,
  ].join("\n");
}

/**
 * The longest a reservation can be believed. A live owner holds it for as long as its post runs, so this is no lease
 * on the post: it only bounds a recycled pid that now names some other process. It is far above the post's own timeout.
 */
export const USE_RESERVATION_MAX_MS = 60 * MS_PER_MINUTE;
/** The post's own bound, so a live owner cannot hold the reservation for ever. */
export const USE_POST_TIMEOUT_MS = 5 * MS_PER_MINUTE;

/** Signal 0 probes without sending: EPERM still means the process exists. */
export function pidAlive(pid: number, kill: (pid: number, signal: 0) => unknown = process.kill.bind(process)): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Post the use reading once per UTC day, at most one post in flight, and a killed run does not lose the day.
 *
 * The check and a RESERVATION (`useReservedAt`, `useReservedBy` the owner's pid) happen in one locked
 * read-modify-write before the post, so two racing ticks see one reservation and one posts. The reservation is held
 * for as long as its OWNER IS ALIVE, however slow the post: an elapsed time cannot tell a slow owner from a dead one
 * (a lease did not, #53), a pid can. A reservation whose owner is gone -- killed between the reservation and the
 * commit -- is taken over, so the day is not lost. The COMMIT (`usePostedOn`) is written only after the post
 * returned. A kill after the post but before the commit posts again at the takeover: a repeat, never a gap.
 * A post that throws releases the reservation at once. The post runs outside the lock (a `gh` call must not hold the
 * ledger the 10 s probe writes). A ledger nobody could read posts nothing: it would say "unknown" about a file, not the fleet.
 */
export function postUseOnce({ path, now, post, read, write, lock = write ? unlocked : withFileLock, pid = process.pid, alive = pidAlive }: {
        path: string; now: number; post: (body: string) => void; read?: typeof readFileSync; write?: typeof writeFileSync;
        lock?: typeof withFileLock; pid?: number; alive?: (pid: number) => boolean;
    }): "posted" | "already-posted" | "in-progress" | "unreadable" {
  const day = utcDay(now);
  let body: string | null = null;
  let outcome: "already-posted" | "in-progress" | "unreadable" = "unreadable";
  const update = (change: (state: CapturesState) => CapturesState | null) => lock(path, () => {
    const state = readCapturesState(path, read);
    const next = state && change(state);
    if (next) writeCapturesState(path, next, write);
  });
  const held = (state: CapturesState) => state.useReservedAt !== undefined && state.useReservedBy !== undefined
    && state.useReservedAt <= now && now - state.useReservedAt < USE_RESERVATION_MAX_MS && alive(state.useReservedBy);
  update((state) => {
    if (state.usePostedOn === day) { outcome = "already-posted"; return null; }
    if (held(state)) { outcome = "in-progress"; return null; }
    body = useBody(useReading(state, now), now);
    return { ...state, useReservedAt: now, useReservedBy: pid };
  });
  if (body === null) return outcome;
  try {
    post(body);
  } catch (cause) {
    update((state) => ({ ...state, useReservedAt: undefined, useReservedBy: undefined }));
    throw cause;
  }
  update((state) => ({ ...state, usePostedOn: day, useReservedAt: undefined, useReservedBy: undefined }));
  return "posted";
}

export type OverdueEntry = {name: string, state: string, ageMs: number, reason: string|null};

/**
 * Workers non-ready for at least `thresholdMs`, oldest first -- the only ones a cause should ever fire
 * for. A worker warming for mere seconds has a `since` of `now` (or close to it) and never reaches this
 * list: the positive control this row exists to keep, proven in the fixtures below rather than argued.
 */
export function overdue(rows: FleetRow[], state: SinceState, now: number, thresholdMs: number): OverdueEntry[] {
  return rows
    .filter((row) => state[row.name] !== undefined && now - state[row.name] >= thresholdMs)
    .map((row) => ({ name: row.name, state: row.state, ageMs: now - state[row.name],
      reason: row.readiness?.reason ?? null }))
    .sort((a, b) => b.ageMs - a.ageMs);
}

function describeAge(ms: number) {
  const minutesPerDay = MINUTES_PER_HOUR * HOURS_PER_DAY;
  const totalMinutes = Math.floor(ms / MS_PER_MINUTE);
  const days = Math.floor(totalMinutes / minutesPerDay);
  const hours = Math.floor((totalMinutes % minutesPerDay) / MINUTES_PER_HOUR);
  const minutes = totalMinutes % MINUTES_PER_HOUR;
  if (days > 0) return `${days}d${String(hours).padStart(2, "0")}h`;
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  return `${minutes}m`;
}

/** The comment this posts when something needs attention. */
export function watchBody(entries: OverdueEntry[]): string {
  return [
    `**${entries.length} worker(s) non-\`ready\` past the threshold** (#1815).`,
    ...entries.map((e) => `- \`${e.name}\` ${e.state} for ${describeAge(e.ageMs)}`
      + (e.reason ? ` -- ${e.reason}` : "")),
    "`npm run fleet:recover -- --limit=<name>` clears a held foreground worker without a console reboot; "
    + "`npm run fleet:status` for the live reading.",
  ].join("\n");
}

/** What this watch has to say about the fleet itself: a line to post, and the box it names (`null` for a fleet-wide line). */
export type Oddity = {line: string, box: string | null};
export type BoxValue = {box: string, value: string};

/** What a worker's `/health` says before its first sample lands: a placeholder, not a reading of the box. */
const NOT_YET_SAMPLED = "unknown";

const OFF_FLEET_FIELDS = [
  { field: "windowsBuild", label: "build" },
  { field: "displayMode", label: "display" },
];

/** Reachable boxes only, by name: `values` is keyed by URL, and a placeholder or an unreachable box is no reading. */
export function boxValues(drift: Drift, rows: FleetRow[]): BoxValue[] {
  const reachable = new Map(rows.flatMap((row) => (row.url && row.state !== "unreachable" ? [[row.url, workerKey(row.name)] as const] : [])));
  return Object.entries(drift.values).flatMap(([url, value]) => {
    const box = reachable.get(url);
    const known = typeof value === "string" && value !== "" && value !== NOT_YET_SAMPLED;
    return box !== undefined && known ? [{ box, value }] : [];
  });
}

/**
 * The value most boxes hold, or `null` when two values are level at the top. Fewer than three boxes holding a value
 * (the row's "too few to have a fleet value") need no rule of their own: two that disagree are always level, so they
 * land here, and `fleet-split` is what they raise.
 */
function fleetValue(readings: BoxValue[]): string | null {
  const counts = new Map<string, number>();
  for (const { value } of readings) counts.set(value, (counts.get(value) ?? 0) + 1);
  const [first, second] = [...counts].sort((a, b) => b[1] - a[1]);
  return second && first[1] === second[1] ? null : first[0];
}

/** The drift this reading carries for one field, whichever of the two lists `fleetStatus` put it in. */
function driftNamed(field: string, status: { mismatches?: Drift[], reportedOnly?: Drift[] }): Drift | undefined {
  return [...(status.mismatches ?? []), ...(status.reportedOnly ?? [])].find((candidate) => candidate.field === field);
}

function oddBoxes({ field, label }: { field: string, label: string }, status: { rows: FleetRow[], mismatches?: Drift[], reportedOnly?: Drift[] }): Oddity[] {
  const drift = driftNamed(field, status);
  const readings = drift ? boxValues(drift, status.rows) : [];
  const distinct = [...new Set(readings.map(({ value }) => value))].sort();
  if (distinct.length < 2) return [];
  const fleet = fleetValue(readings);
  if (fleet === null) return [{ box: null, line: `fleet-split: ${label} ${distinct.join(", ")}` }];
  return readings.filter(({ value }) => value !== fleet).sort((a, b) => a.box.localeCompare(b.box))
    .map(({ box, value }) => ({ box, line: `${box}: ${label} ${value} (fleet ${fleet})` }));
}

/**
 * The Edge updater the worker's guard found back on (#5022, under #4405). Unlike build and display there is no fleet value to be
 * off from: each box's own reading is the answer, so `drift` and `stale` are odd, and `ok`, `absent` (a worker that does not
 * report the field yet) and the `unknown` placeholder are not. The line is `edge-updater: <box> <state>`, not the `<box>: <label>`
 * of the build and display lines, so `boxOfLine` must read both shapes or an asleep box's entry is not carried.
 */
const EDGE_UPDATER_FIELD = "edgeUpdaterGuard";
const EDGE_UPDATER_ODD = new Set(["drift", "stale"]);
const EDGE_UPDATER_PREFIX = "edge-updater: ";

function edgeUpdaterLines(status: { rows: FleetRow[], mismatches?: Drift[], reportedOnly?: Drift[] }): Oddity[] {
  const drift = driftNamed(EDGE_UPDATER_FIELD, status);
  const odd = drift ? boxValues(drift, status.rows).filter(({ value }) => EDGE_UPDATER_ODD.has(value)) : [];
  return odd.sort((a, b) => a.box.localeCompare(b.box))
    .map(({ box, value }) => ({ box, line: `${EDGE_UPDATER_PREFIX}${box} ${value}` }));
}

/**
 * Every reachable box whose OWN reported Edge version is not the pin (`edge.version` in `deploy-pins.json`), one line each: `edge-pin: <box> <version> (pin <pin>)` (#5660).
 * Unlike build and display the reference is not the fleet's majority but the pin, so a fleet that agrees on the wrong build is still odd, and the
 * reading is `fleetStatus`' `browserVersions` (what each box said) and never the pin file's. An unreachable box, a box that reported nothing and the
 * `unknown` placeholder are no reading, and a status with no `browserVersions` (a reader that predates it) claims nothing was read.
 */
export function edgePinLines(status: { rows: FleetRow[], browserVersions?: Record<string, string | null> }, pin: string): Oddity[] {
  const reported = status.browserVersions ?? {};
  return status.rows
    .flatMap((row) => {
      const version = row.url && row.state !== "unreachable" ? reported[row.url] : null;
      const known = typeof version === "string" && version !== NOT_YET_SAMPLED;
      return known && version !== pin ? [{ box: workerKey(row.name), version }] : [];
    })
    .sort((a, b) => a.box.localeCompare(b.box))
    .map(({ box, version }) => ({ box, line: `${EDGE_PIN_PREFIX}${box} ${version} (pin ${pin})` }));
}

const EDGE_PIN_PREFIX = "edge-pin: ";
/** The Edge build the fleet is pinned to: `edge.version` in `deploy-pins.json`, the one manifest (A11-205). A manifest that declares none THROWS, because no pin would read as no finding. */
export function readEdgePin(read: () => string = () => readFileSync(DEPLOY_PINS_PATH, "utf8")): string {
  const pin = parseEdgePin(read());
  if ("refusal" in pin) throw new Error(`no box can be compared to the Edge pin: ${pin.refusal}`);
  return pin.edge.version;
}

/**
 * Every box off the fleet's Windows build or display mode, with its Edge updater back on, or off the Edge pin, in this reading: one line per box.
 * Pure: the drift it reads is what `fleetStatus` returns, so a fleet that agrees (or a field nobody reports) draws nothing. `edgePin` absent
 * means the pin was not read, and no Edge-pin line is drawn.
 */
export function offFleetLines(status: { rows: FleetRow[], mismatches?: Drift[], reportedOnly?: Drift[], browserVersions?: Record<string, string | null> }, edgePin?: string): Oddity[] {
  return [...OFF_FLEET_FIELDS.flatMap((spec) => oddBoxes(spec, status)), ...edgeUpdaterLines(status), ...(edgePin === undefined ? [] : edgePinLines(status, edgePin))];
}

/**
 * One tick's worth of the off-fleet ledger, and which lines are NEW this tick. A line seen before keeps its first-seen
 * time and is not new; a line no longer found is dropped, so a box that returned to the fleet's value clears itself.
 * `keep` says which unfound entries are carried instead: those about a box that did not answer this tick, because no
 * answer is not a return to the fleet's value.
 */
export function advanceOffFleet(found: Oddity[], previous: SinceState, { now, keep }: { now: number, keep: (line: string) => boolean }): { state: SinceState, fresh: string[] } {
  const state: SinceState = {};
  for (const [line, since] of Object.entries(previous)) if (keep(line)) state[line] = since;
  for (const { line } of found) state[line] = previous[line] ?? now;
  return { state, fresh: found.filter(({ line }) => previous[line] === undefined).map(({ line }) => line) };
}

/** The comment body for lines not posted before. */
export function offFleetBody(lines: string[]): string {
  return [
    `**${lines.length} new on the fleet watch, ahead of capture** (#4447, #5022, #4405, #5660).`,
    ...lines.map((line) => `- ${line}`),
    "`npm run fleet:status` for the live reading.",
  ].join("\n");
}

/** The refusal `fleet-auto-off.ts` recorded on its last tick that held a shutdown back (#3275). */
export type AutoOffRefusal = { reason: string, detail: string, at: number };

/**
 * @param {string} text the control host's auto-off state file, or `{}` when it has none
 * @returns {AutoOffRefusal | null} `null` when the last tick refused nothing
 */
export function parseAutoOffRefusal(text: string): AutoOffRefusal | null {
  const refusal = JSON.parse(text)?.refusal;
  const valid = refusal && typeof refusal.reason === "string" && typeof refusal.detail === "string"
    && Number.isFinite(refusal.at);
  return valid ? { reason: refusal.reason, detail: refusal.detail, at: refusal.at } : null;
}

/** Where and when a read of the record is mirrored; `path` and `write` are for a test. */
export type AutoOffMirror = { readAt: number, path?: string, write?: (path: string, data: string) => void };

/**
 * Write the record this watch just read, whole, beside the epoch ms it was read at. `readAt` is the reader's only
 * clock: a run that could not read writes nothing, so the mirror ages, and an old `readAt` says "nobody looked"
 * where `record.refusal === null` says "looked, and nothing is refused". The record is kept verbatim (not just the
 * refusal `parseAutoOffRefusal` keeps) so a field the producer adds later reaches the reader without a change here.
 *
 * @param {string} text the control host's auto-off state file, or `{}` when it has none
 */
export function mirrorAutoOffRecord(text: string, { readAt, path = AUTO_OFF_MIRROR_PATH, write = replaceFile }: AutoOffMirror) {
  write(path, `${JSON.stringify({ readAt, record: JSON.parse(text) }, null, 2)}\n`);
}

/** A mirror that cannot be written must not hide the refusal that WAS read: say so on stderr and carry on. */
function mirrorOrSay(text: string, mirror: AutoOffMirror) {
  try {
    mirrorAutoOffRecord(text, mirror);
  } catch (cause) {
    console.error(`CANNOT WRITE the auto-off mirror: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/**
 * Write the drift record this watch just read, whole, beside the epoch ms it was read at: `{ readAt, record }`, as `mirrorAutoOffRecord` does. `readAt` is the
 * reader's only clock, so a run that could not read writes nothing and the mirror AGES -- an old `readAt` says "nobody looked", which is not the same claim as a
 * record that lists no difference. The record is kept as it was written (it holds inventory names, fields and versions, never an address, `fleet-drift.ts`), except that
 * a difference a trial made is left out (A11-835): `incident:fleet-drift` announces everything the mirror lists, and a trial is not drift.
 *
 * @param {string} text the control host's drift record, or `{}` when the hourly check has not written one
 */
export function mirrorFleetDriftRecord(text: string, { readAt, path = FLEET_DRIFT_MIRROR_PATH, write = replaceFile }: AutoOffMirror) {
  write(path, `${JSON.stringify({ readAt, record: withoutTrialDifferences(JSON.parse(text)) }, null, 2)}\n`);
}

/** The drift record without the entries marked with a trial's owner. A record with no list of differences is passed on as it is. */
function withoutTrialDifferences(record: { differences?: unknown }): unknown {
  if (!Array.isArray(record.differences)) return record;
  return { ...record, differences: record.differences.filter((difference) => typeof difference?.trial !== "string") };
}

/**
 * The hourly drift record, read FROM the control host and mirrored for the agents host. A host that cannot be read THROWS, and so does a record that is not JSON:
 * the mirror then keeps its old `readAt`. A missing file is `{}`, a check that never ran.
 */
export function readFleetDriftRecord(
  readState: () => string = () => sshToControlPlane(`cat ${CONTROL_PLANE_CHECKOUT}/${FLEET_DRIFT_PATH} 2>/dev/null || echo '{}'`, { capture: true }),
  mirror?: AutoOffMirror,
): string {
  const text = readState();
  if (mirror) mirrorFleetDriftRecord(text, mirror);
  return text;
}

/**
 * Mirror the drift record, or SAY it could not be: `true` when the mirror is fresh, `false` when the read or the write failed (stderr names why). An unread
 * record is not a clean one, so `exitCodeFor` does not let a tick that could not mirror it read as quiet.
 */
export function mirrorDriftOrSay({ readState, path, write, now = Date.now }: {
  readState?: () => string; path?: string; write?: AutoOffMirror["write"]; now?: () => number;
} = {}): boolean {
  try {
    readFleetDriftRecord(readState, { readAt: now(), path, write });
    return true;
  } catch (cause) {
    console.error(`CANNOT MIRROR the fleet drift record from the control host: ${cause instanceof Error ? cause.message : String(cause)}`);
    return false;
  }
}

/**
 * The auto-off timer's refusal, read FROM the control host (this watch runs on the agents host, where the state file
 * is not): ssh, or local when this is the control plane. A host that cannot be read THROWS rather than answering
 * `null`: "no refusal" and "I did not look" are different states. A missing file is `{}`, a timer that never ticked.
 *
 * Given a `mirror`, a read that succeeded is also written to the mirror file (#3860); a read that threw wrote nothing.
 */
export function readAutoOffRefusal(
  readState: () => string = () => sshToControlPlane(`cat ${CONTROL_PLANE_CHECKOUT}/${AUTO_OFF_STATE_PATH} 2>/dev/null || echo '{}'`,
    { capture: true }),
  mirror?: AutoOffMirror,
): AutoOffRefusal | null {
  const text = readState();
  const refusal = parseAutoOffRefusal(text);
  if (mirror) mirrorOrSay(text, mirror);
  return refusal;
}

export function refusalBody(refusal: AutoOffRefusal, now: number): string {
  return [
    `**The auto-off timer is refusing to power workers off** (\`${refusal.reason}\`, ${describeAge(now - refusal.at)} ago, #3275).`,
    `- ${refusal.detail}`,
    "The checkout it runs from is not `main`'s, so an idle fleet stays powered on until a `fleet:*` play moves it.",
  ].join("\n");
}

const UNIT_DRIFT_LINE_PREFIX = "unit-drift: ";

/** What one tick's unit-drift reading adds: lines to raise, units only reported, and why it could not tell (`null` if it could). */
export type UnitDriftTick = { found: Oddity[], notShipped: string[], cannotTell: string | null };

/** Pure: the ATTENTION lines of one drift reading, the units it only reports, and its `CANNOT_TELL` reason. */
export function unitDriftTick(drift: Reading): UnitDriftTick {
  if (drift.verdict === VERDICT.CANNOT_TELL) return { found: [], notShipped: [], cannotTell: drift.reason ?? "no reason given" };
  const found = drift.findings.filter(({ kind }) => ATTENTION_KINDS.includes(kind))
    .map(({ unit, kind }) => ({ box: null, line: `${UNIT_DRIFT_LINE_PREFIX}${unit} ${kind}` }));
  const notShipped = drift.findings.filter(({ kind }) => kind === KIND.NOT_SHIPPED).map(({ unit }) => unit);
  return { found, notShipped, cannotTell: null };
}

/** The comment body for drift lines not posted before. */
export function unitDriftBody(lines: string[]): string {
  return [
    `**${lines.length} control-plane unit(s) not running the text this repository ships** (#4714).`,
    ...lines.map((line) => `- ${line.slice(UNIT_DRIFT_LINE_PREFIX.length)}`),
    "The installed copy is the program: re-run the playbook that ships it, and `node src/control-unit-drift.ts` for the live reading.",
  ].join("\n");
}

const INSTALL_SERVER_LINE_PREFIX = "install-server: ";

/** What one tick's reading of the install server adds: lines to raise, and why part of it could not be told (`null` if all could). */
export type InstallServerTick = { found: Oddity[], cannotTell: string | null };

/** The comment body for install-server lines not posted before. */
export function installServerBody(lines: string[]): string {
  return [
    `**${lines.length} file(s) on the install server are not what \`main\` holds** (A11-827): a box installed now gets them.`,
    ...lines.map((line) => `- ${line.slice(INSTALL_SERVER_LINE_PREFIX.length)}`),
    "`node src/install-server-drift.ts` for the live reading; `ansible/install-server.yml` lays the server again.",
  ].join("\n");
}

/**
 * The install-server reading of this tick, and whether the standing lines carry: with no reader nothing is claimed, and a reading that could not look
 * (all or part) clears nothing. It says why on stderr, as `unitDriftReading` does.
 */
async function installServerTick(read: (() => Promise<InstallServerReading>) | undefined): Promise<{ tick: InstallServerTick, carry: boolean }> {
  if (!read) return { tick: { found: [], cannotTell: null }, carry: true };
  let reading: InstallServerReading;
  try {
    reading = await read();
  } catch (cause) {
    reading = { verdict: VERDICT.CANNOT_TELL, findings: [], reason: cause instanceof Error ? cause.message : String(cause) };
  }
  const found = reading.findings.map(({ file, kind }) => ({ box: null, line: `${INSTALL_SERVER_LINE_PREFIX}${file} ${kind}` }));
  const cannotTell = reading.reason ?? null;
  if (cannotTell !== null) console.error(`CANNOT READ the install server: ${cannotTell}`);
  return { tick: { found, cannotTell }, carry: cannotTell !== null };
}

/**
 * Fold one reading of the fleet into the persisted ledger. Exported so `fleet-auto-off.ts` can feed the
 * same ledger from its own 10 s probe: the hourly poll alone never sees a worker that boots, works and is
 * powered off between two polls (#3208).
 *
 * The read, the advance and the write happen under `withFileLock`, so concurrent writers each see the other's rise.
 */
export function recordCaptures(rows: FleetRow[], { path, at, read, write, lock = write ? unlocked : withFileLock }: {
        path: string; at: number; read?: typeof readFileSync; write?: typeof writeFileSync;
        lock?: typeof withFileLock;
    }) {
  lock(path, () => writeCapturesState(path, advanceCaptures(rows, readCapturesState(path, read), at), write));
}

export type WatchDeps = {
    getStatus?: StatusReader; now?: () => number; statePath?: string; capturesPath?: string; offFleetPath?: string;
    thresholdMs?: number; read?: typeof readFileSync; write?: typeof writeFileSync;
    /** The control host's installed units against the shipped ones. Absent: not read this tick, and the ledger's drift lines stand. */
    unitDrift?: () => Reading;
    /** What the install server serves against `main` (A11-827). Absent: not read this tick, and its lines stand. */
    installServer?: () => Promise<InstallServerReading>;
    /** The Windows build spread and its one stop-the-line incident (#5026). Absent: not read this tick, and nothing is claimed. */
    buildIncident?: (status: BuildStatus) => BuildIncidentTick;
    /** The fleet lock on the control plane at this tick's clock (see `readFleetLock`). Absent: not read this tick, and the lock line stands. */
    fleetLock?: (now: number) => FleetLockReading;
    /** The Edge build the manifest pins (see `readEdgePin`). Absent: `deploy-pins.json` beside this file. */
    edgePin?: () => string;
    /** Where the off-fleet ledger is written when it is not `write`: a dry run must not use up the lines a posting run will say. */
    writeOffFleet?: (path: string, data: string) => void;
};

/**
 * Read the live fleet, advance and persist the non-ready-since state and the capture times, and report who
 * is overdue and which boxes are newly off the fleet's build or display mode, or with the Edge updater back on (#4447, #5022).
 * Everything above this function is pure; this is the one place I/O and the clock meet, and every piece
 * of it is a parameter with a real default -- the shape `runLabStatus`'s `run` parameter already
 * established for the identical reason: a test drives this without a fleet, a fleet, or a clock.
 */
export async function watchFleet(deps: WatchDeps = {}): Promise<WatchFound> {
  const getStatus = deps.getStatus ?? fleetStatus;
  const now = deps.now ?? Date.now;
  const statePath = deps.statePath ?? DEFAULT_STATE_PATH;
  const thresholdMs = deps.thresholdMs ?? DEFAULT_THRESHOLD_MS;
  const status = await getStatus();
  const at = now();
  const previous = readState(statePath, deps.read);
  const next = advance(status.rows, previous, at);
  writeState(statePath, next, deps.write);
  recordFleetTick(status.rows, { path: deps.capturesPath ?? DEFAULT_CAPTURES_STATE_PATH, at, read: deps.read, write: deps.write });
  const { offFleet, unitDrift, installServer } = recordOffFleet(status, at, deps, await installServerTick(deps.installServer));
  const buildIncident = deps.buildIncident ? deps.buildIncident(withoutParkedRows(status)) : NO_INCIDENT_TICK;
  return { overdue: overdue(status.rows, next, at, thresholdMs), offFleet, unitDrift, installServer, buildIncident };
}

/** The reading without its parked boxes (A11-835). A parked box never answers, so it would count as "not read" and hold a build incident open for ever. */
function withoutParkedRows<T extends { rows: FleetRow[]; parked?: { box: string }[] }>(status: T): T {
  const parked = new Set((status.parked ?? []).map(({ box }) => box));
  return { ...status, rows: status.rows.filter((row) => !parked.has(workerKey(row.name))) };
}

/** The install-server lines not posted before, and why part of the server could not be told. */
export type InstallServerFound = { fresh: string[], cannotTell: string | null };

/** What one tick found: stuck workers, new off-fleet lines, and the control-plane unit-drift (#4714) and install-server (A11-827) readings. */
export type WatchFound = { overdue: OverdueEntry[], offFleet: string[], unitDrift: { fresh: string[], notShipped: string[], cannotTell: string | null }, installServer: InstallServerFound, buildIncident: BuildIncidentTick };

/** The off-fleet, unit-drift and install-server lines this tick that were not posted before; the one ledger is read and rewritten here. */
function recordOffFleet(status: { rows: FleetRow[], mismatches?: Drift[], reportedOnly?: Drift[], browserVersions?: Record<string, string | null> }, at: number, deps: WatchDeps,
  server: Awaited<ReturnType<typeof installServerTick>>) {
  const path = deps.offFleetPath ?? DEFAULT_OFF_FLEET_STATE_PATH;
  const drift = unitDriftReading(deps.unitDrift);
  const lock = fleetLockTick(deps.fleetLock, at);
  const { state, fresh } = advanceOffFleet([...offFleetLines(status, (deps.edgePin ?? readEdgePin)()), ...drift.tick.found, ...server.tick.found, ...lock.found], readState(path, deps.read),
    { now: at, keep: carriesEntry(status.rows, { unitDrift: drift.carry, installServer: server.carry, fleetLock: lock.carry }) });
  writeState(path, state, deps.writeOffFleet ?? deps.write);
  const isDrift = (line: string) => line.startsWith(UNIT_DRIFT_LINE_PREFIX);
  const isServer = (line: string) => line.startsWith(INSTALL_SERVER_LINE_PREFIX);
  return {
    offFleet: fresh.filter((line) => !isDrift(line) && !isServer(line)),
    installServer: { fresh: fresh.filter(isServer), cannotTell: server.tick.cannotTell },
    unitDrift: { fresh: fresh.filter(isDrift), notShipped: drift.tick.notShipped, cannotTell: drift.tick.cannotTell },
  };
}

/** `watchFleet`'s stuck workers alone. */
export async function watch(deps: WatchDeps = {}): Promise<OverdueEntry[]> {
  return (await watchFleet(deps)).overdue;
}

/**
 * The drift reading of this tick, and whether an unread host means the last lines stand. A reader that THROWS (the playbooks
 * could not be listed) is `CANNOT_TELL` like a host that could not be read: both are "I did not look", and both say so on stderr.
 * With no reader at all (a caller that did not ask) the lines are carried and nothing is claimed.
 */
function unitDriftReading(read: (() => Reading) | undefined): { tick: UnitDriftTick, carry: boolean } {
  if (!read) return { tick: { found: [], notShipped: [], cannotTell: null }, carry: true };
  let reading: Reading;
  try {
    reading = read();
  } catch (cause) {
    reading = { verdict: VERDICT.CANNOT_TELL, findings: [], reason: cause instanceof Error ? cause.message : String(cause) };
  }
  const tick = unitDriftTick(reading);
  if (tick.cannotTell !== null) console.error(`CANNOT READ the control host's unit drift: ${tick.cannotTell}`);
  return { tick, carry: tick.cannotTell !== null };
}

const FLEET_LOCK_LINE_PREFIX = "fleet-lock: ";

/**
 * The fleet-lock line this tick raises, if any (#4405 item 2). A lock whose operation never ENDED and whose expiry has passed is
 * a run that died still holding the fleet awake: `stale since` names the moment it stopped counting. A lock its operation
 * ENDED lets go on its own after the grace, which is the design and not a fault, so it raises nothing. A lock that cannot be
 * read is never quiet: the fleet may be held, and nobody can say. The unreadable line is constant, so the ledger posts it once.
 */
export function fleetLockLines(reading: FleetLockReading): Oddity[] {
  if (reading.state === "unreadable") return [{ box: null, line: `${FLEET_LOCK_LINE_PREFIX}unreadable` }];
  if (reading.state !== "stale" || reading.lock.endedAt !== undefined) return [];
  const { operation, expiresAt } = reading.lock;
  return [{ box: null, line: `${FLEET_LOCK_LINE_PREFIX}${operation} stale since ${new Date(expiresAt).toISOString()}` }];
}

/**
 * The fleet-lock lines of this tick, and whether an absent reader means the last one stands. With no reader at all (a caller
 * that did not ask) the line is carried the same way the unit-drift line is: nothing is claimed about a lock that was not read.
 */
function fleetLockTick(read: ((now: number) => FleetLockReading) | undefined, now: number): { found: Oddity[], carry: boolean } {
  if (!read) return { found: [], carry: true };
  return { found: fleetLockLines(read(now)), carry: false };
}

/** The box a ledger line is about: `a11y-worker-3: build ...` and `edge-updater: a11y-worker-3 drift` name it in different places. */
function boxOfLine(line: string): string {
  const prefix = [EDGE_UPDATER_PREFIX, EDGE_PIN_PREFIX].find((candidate) => line.startsWith(candidate));
  return prefix ? line.slice(prefix.length).split(" ")[0] : line.split(": ")[0];
}

/** Entries about a box that did not answer, or about the control host's units, the install server or the fleet lock that could not be read, are not cleared by silence. */
function carriesEntry(rows: FleetRow[], carry: { unitDrift: boolean, installServer: boolean, fleetLock: boolean }): (line: string) => boolean {
  const asleep = new Set(rows.filter((row) => row.state === "unreachable").map((row) => workerKey(row.name)));
  return (line) => asleep.has(boxOfLine(line))
    || (carry.unitDrift && line.startsWith(UNIT_DRIFT_LINE_PREFIX))
    || (carry.installServer && line.startsWith(INSTALL_SERVER_LINE_PREFIX))
    || (carry.fleetLock && line.startsWith(FLEET_LOCK_LINE_PREFIX));
}

/** What `readRefusalOrSay` answers: the refusal, `null` for a host that was read and refused nothing, or `UNREAD` (#4734). */
export const UNREAD = "unread" as const;
export type AutoOffReading = AutoOffRefusal | null | typeof UNREAD;

/**
 * The auto-off refusal, `null` when the host was read and refused nothing, or `UNREAD` when it could not be read --
 * which also SAYS so on stderr. `UNREAD` is not `null`: an unread host is not a clean one (#4734, #4714's shape).
 * A read that succeeded is mirrored for `org-health` (#3860); one that threw leaves the mirror to age.
 *
 * @param {{ readState?: () => string, path?: string, now?: () => number }} [deps] for a test
 */
export function readRefusalOrSay({ readState, path, now = Date.now }: { readState?: () => string; path?: string; now?: () => number; } = {}): AutoOffReading {
  try {
    return readAutoOffRefusal(readState, { readAt: now(), path });
  } catch (cause) {
    console.error(`CANNOT READ the auto-off refusal from the control host: ${cause instanceof Error ? cause.message : String(cause)}`);
    return UNREAD;
  }
}

/**
 * ATTENTION when this tick has anything new to say. Otherwise QUIET -- unless the control host's units or its install server could not be read,
 * or its auto-off refusal could not be read (#4734), which is `CANNOT_ASK` and never QUIET (#4714): an unread host is not a clean one. ATTENTION outranks it, because a
 * finding that was made stays made whatever the host will not say about the rest.
 */
export function exitCodeFor(found: WatchFound, refusal: AutoOffReading, driftMirrored = true): number {
  const refused = refusal !== null && refusal !== UNREAD;
  const attention = found.overdue.length > 0 || found.offFleet.length > 0 || found.unitDrift.fresh.length > 0 || found.installServer.fresh.length > 0 || found.buildIncident.fresh.length > 0 || refused;
  if (attention) return EXIT.ATTENTION;
  const unread = found.unitDrift.cannotTell !== null || found.installServer.cannotTell !== null || found.buildIncident.cannotAsk !== null || refusal === UNREAD || !driftMirrored;
  return unread ? EXIT.CANNOT_ASK : EXIT.QUIET;
}

/** The tick's own reader of the control host's units: the host through ssh, the playbooks and unit files from this checkout. */
const readUnitDrift = () => controlUnitDrift({ readHost: readControlHost, ...checkoutSource });

/** Every heading that has something new this tick, in one comment. */
function attentionBody({ overdue: stuck, offFleet, unitDrift, installServer, buildIncident }: WatchFound, refusal: AutoOffReading): string {
  return [stuck.length ? watchBody(stuck) : null, offFleet.length ? offFleetBody(offFleet) : null,
    unitDrift.fresh.length ? unitDriftBody(unitDrift.fresh) : null, installServer.fresh.length ? installServerBody(installServer.fresh) : null,
    buildIncident.fresh.length ? incidentFiledBody(buildIncident.fresh) : null,
    refusal !== null && refusal !== UNREAD ? refusalBody(refusal, Date.now()) : null].filter(Boolean).join("\n\n");
}

/** The once-a-day use reading. Without `--post` it is only printed: the day is never marked by a dry run. */
function postDailyUse(post: boolean) {
  const post_ = (body: string) => execFileSync("gh", ["issue", "comment", String(ORG_READING_ISSUE), "--body", body], { stdio: "inherit", timeout: USE_POST_TIMEOUT_MS });
  if (post) {
    postUseOnce({ path: DEFAULT_CAPTURES_STATE_PATH, now: Date.now(), post: post_ });
    return;
  }
  const state = readCapturesState(DEFAULT_CAPTURES_STATE_PATH);
  if (state) console.log(useBody(useReading(state, Date.now()), Date.now()));
}

/**
 * What a run reaches outside this process, each with its live default, so a test runs the command's own tick. `watch` is laid over the live readers,
 * and the install server is asked through `installReaders` so that the wiring from the port to the comment is the thing under test.
 */
export type TickSeams = {
  watch?: Partial<WatchDeps>;
  installReaders?: Readers;
  readRefusal?: () => AutoOffReading;
  mirrorDrift?: () => boolean;
  dailyUse?: (post: boolean) => void;
  comment?: (body: string) => void;
};

const commentOnOrgReading = (body: string) => { execFileSync("gh", ["issue", "comment", String(ORG_READING_ISSUE), "--body", body], { stdio: "inherit" }); };

/** The scheduled run's readers. Without `--post` nothing is written that a posting run would need: no incident and no ledger line. */
function scheduledWatchDeps(argv: string[], { installReaders = liveReaders, watch }: TickSeams): WatchDeps {
  const post = argv.includes("--post");
  const thresholdArg = argv.find((a) => a.startsWith("--threshold-ms="));
  const thresholdMs = thresholdArg ? Number(thresholdArg.slice("--threshold-ms=".length)) : undefined;
  return { ...(thresholdMs === undefined ? {} : { thresholdMs }), unitDrift: readUnitDrift,
    installServer: () => installServerDrift(installReaders),
    fleetLock: (now) => readFleetLock(now, { log: (line) => console.error(line) }),
    buildIncident: (status) => fleetBuildIncidentTick(status, post ? ghIncidentDeps() : readOnlyIncidentDeps(ghIncidentDeps())),
    ...(post ? {} : { writeOffFleet: () => undefined }), ...watch };
}

/** One run of the command: read, say what is new, comment it under `--post`, and answer the exit code. */
export async function runTick(argv: string[], seams: TickSeams = {}): Promise<number> {
  const { readRefusal = readRefusalOrSay, mirrorDrift = mirrorDriftOrSay, dailyUse = postDailyUse, comment = commentOnOrgReading } = seams;
  const post = argv.includes("--post");
  let found;
  try {
    found = await watchFleet(scheduledWatchDeps(argv, seams));
  } catch (cause) {
    console.error(`CANNOT ASK: ${cause instanceof Error ? cause.message : String(cause)}`);
    return EXIT.CANNOT_ASK;
  }
  dailyUse(post);
  const refusal = readRefusal();
  // Every run mirrors, as `readRefusalOrSay` does for the auto-off record: the mirror's `readAt` is when anyone last looked, and a dry run looked.
  const driftMirrored = mirrorDrift();
  if (found.unitDrift.notShipped.length) {
    console.log(`unit-drift, reported and not raised: ${found.unitDrift.notShipped.join(", ")} installed on the control host and shipped by no playbook`);
  }
  const exitCode = exitCodeFor(found, refusal, driftMirrored);
  if (exitCode !== EXIT.ATTENTION) return exitCode;
  const body = attentionBody(found, refusal);
  console.log(body);
  if (post) comment(body);
  return exitCode;
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) process.exitCode = await runTick(process.argv);
