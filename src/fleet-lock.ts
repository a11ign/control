/**
 * THE FLEET LOCK (a11ign#5014, #4405 item 2): a fleet operation says "the boxes are mine" in a file, and
 * `fleet-auto-off.ts` reads it. One file on the control plane, `runs/fleet-lock.json`, written by the operation
 * itself -- which is why auto-off may read it where it may not read `Fleet-hold-until:` (#2737: a hold is a
 * sentence anyone can write, and this is a fact the operation wrote about itself).
 *
 * WHY THE UNIT IS NOT ENOUGH (#3543). `a11y-fleet-<playbook>` keeps every box while it RUNS, and a run that FAILS is
 * `finished` to that reading, so five idle minutes later the boxes are powered off before the next attempt of the
 * same operation: the chairman's "runs 2 onward: UNREACHABLE". The lock has to outlive the unit.
 *
 * ```
 * take        -> a claim { operation, holder, takenAt, expiresAt = takenAt + the operation's longest run }
 * unit ends   -> that claim: { ..., expiresAt = now + LOCK_GRACE_MS, endedAt = now }       (shortened, NOT cleared)
 * expiresAt   -> `stale`: ignored by auto-off, and dropped by the next take
 * ```
 *
 * ONE CLAIM PER RUN (A11-1094). The file holds `claims`, so two runs that walk different boxes each end only their own. Its top-level fields stay, filled
 * from one of the claims, because a checkout on an older version reads and writes the same file; a file in that older form reads as one fleet claim.
 *
 * WHICH CLAIM REFUSES WHICH (a claim without `boxes` is the whole fleet's):
 *
 * ```
 * a take for boxes       is refused by an unended fleet claim, never by another claim for boxes (their leases have decided)
 * a take for the fleet   is refused by an unended claim for boxes, and by an unended fleet claim of a DIFFERENT operation
 * a waiting fleet claim  is not refused by claims for boxes, and keeps new ones out
 * ```
 *
 * A claim that names its unit counts as ENDED once systemd reports that unit's new run as over, so a command that was killed does not block a fleet run
 * until its claim expires. A unit that has not started is not judged.
 *
 * A LOCK NOBODY ENDED stops counting at `expiresAt`, so a crashed run cannot keep the fleet awake for ever (ceo).
 * `unreadable` is its own answer and reads as held, as `play-unreadable` does: a file nobody can read is not
 * evidence that nobody holds it, and the other reading powers a box off mid-operation.
 *
 * THE FILE IS THE CONTROL PLANE'S, reached through `sshToControlPlane` wherever this runs, exactly as the wake-proof
 * ledger is (#3269): the operator's laptop writes it, the timer on the control plane reads it. Every write is ONE
 * remote step under `flock` that reads, decides and writes, so two operations starting together cannot both take
 * it. The step is INLINE `node -e` and not an import from the control plane's checkout, for the reason
 * `fleet-wake.ts`'s `REMOTE_ADVANCE` records (#3271): that checkout has not necessarily moved when this writer runs.
 * Clocks are the caller's `now`: the writer and the timer disagree by seconds at most, against windows of 30 minutes
 * and up.
 *
 * AN ENDED LOCK DOES NOT REFUSE A DIFFERENT OPERATION (judgment, recorded on the row). It still keeps auto-off off
 * for the grace, because the next attempt is the thing it exists for; but `fleet:deploy` straight after a finished
 * `fleet:provision` is the ordinary sequence and must not wait half an hour. What refuses is a lock whose own
 * operation has not ended.
 */
import { hostname } from "node:os";
import { CONTROL_PLANE_CHECKOUT_PATH } from "./control-plane-checkout.ts";
import { sshToControlPlane } from "./control-plane-fleet.ts";

/** The one address, absolute, because `fleet:auto-off`'s timer reads it ON the control plane (`DEFAULT_PROOF_PATH`'s reason). */
export const FLEET_LOCK_PATH = `${CONTROL_PLANE_CHECKOUT_PATH}/runs/fleet-lock.json`;

/**
 * The plays that take the lock: the three that walk the whole fleet and are re-run in sequence when one box fails, `recover.yml`, which reboots a box and
 * so may not start beside a deploy of named boxes, and `own-nvda.yml`, whose run claims its boxes as a deploy of them does (A11-1094).
 * `sleep.yml` never (it is what auto-off dispatches: a lock it took would hold off its own successor).
 */
export const FLEET_LOCK_PLAYBOOKS = ["deploy.yml", "provision-role.yml", "patch.yml", "recover.yml", "own-nvda.yml"];

/**
 * HOW LONG AN ENDED OPERATION'S LOCK KEEPS THE FLEET AWAKE. A JUDGMENT, NOT A MEASUREMENT (the row names 30 minutes):
 * it has to cover reading a failed recap, fixing the cause and typing the same command again, which is the gap the
 * eight hand-run provision attempts of a11ign#4948 lost boxes in, and is six times auto-off's own five-minute idle
 * threshold. Longer buys nothing the next attempt needs and keeps 15 boxes powered after a sequence is finished;
 * shorter is the failure being fixed.
 */
export const LOCK_GRACE_MINUTES = 30;
const MS_PER_MINUTE = 60_000;
export const LOCK_GRACE_MS = LOCK_GRACE_MINUTES * MS_PER_MINUTE;

export type FleetLock = {
  operation: string; holder: string; takenAt: number; expiresAt: number; endedAt?: number;
  /** The boxes this run walks. Absent: the whole fleet. */
  boxes?: string[];
  /** The unit the run starts, and that unit's invocation from before it did, so that an earlier run of the name is never read as this one's end. */
  unit?: string; earlierInvocation?: string;
  /** A fleet run that waits for the claims for boxes to end. */
  waiting?: boolean;
  /** Never in the file: a take that asked to be `idle` answers it, with the deploy units that still run though no claim is left. */
  running?: string[];
};
export type FleetLockReading =
  | { state: "none" }
  | { state: "held" | "stale"; lock: FleetLock }
  | { state: "unreadable"; detail: string };
export type FleetLockState = FleetLockReading["state"];
export type LockTransport = (command: string, options?: { capture?: boolean }) => string;

export type TakeOutcome = { taken: true; lock: FleetLock; replacedUnreadable: boolean } | { taken: false; held: FleetLock };

type LockFiles = { path?: string; transport?: LockTransport };

/** Who is asking, as a lock records it: this process on this machine, which is what one attempt of a sequence is. */
export const lockHolder = (): string => `${hostname()}:${process.pid}`;

const PATH_SHAPE = /^\/[\w./-]+$/;

// The path goes into a remote shell, so it is refused unless it is a plain absolute path (`fleet-wake.ts` does the same).
function shellPath(path: string): string {
  if (!PATH_SHAPE.test(path)) throw new Error(`the fleet lock path is not a plain absolute path: ${path}`);
  return `'${path}'`;
}

/** A MISSING file prints nothing and succeeds, so it reads as no lock; a transport that fails throws. The two must not share a value. */
export const lockReadCommand = (path: string): string => `if [ -f ${shellPath(path)} ]; then cat ${shellPath(path)}; fi`;

/**
 * The claim the file's top-level fields are filled from: of those not expired, an unended one before an ended one, then the latest to expire. So an older
 * checkout reads the lock as held, and as not ended, whenever some claim is. `REMOTE_REPRESENTATIVE` is the same rule for the remote step, written out:
 * a loader (tsx) writes helpers into a function's `toString()` that the remote `node -e` does not have.
 */
function representative<T extends { expiresAt: number; endedAt?: number }>(claims: T[], now: number): T {
  const rank = (claim: T) => (claim.expiresAt > now ? 2 : 0) + (claim.endedAt === undefined ? 1 : 0);
  return claims.reduce((best, claim) => (rank(claim) > rank(best) || (rank(claim) === rank(best) && claim.expiresAt > best.expiresAt) ? claim : best));
}

const REMOTE_REPRESENTATIVE = [
  'const rank = (c, now) => (c.expiresAt > now ? 2 : 0) + (c.endedAt === undefined ? 1 : 0);',
  'const representative = (claims, now) => claims.reduce((best, c) =>',
  '  rank(c, now) > rank(best, now) || (rank(c, now) === rank(best, now) && c.expiresAt > best.expiresAt) ? c : best);',
].join(" ");

/**
 * An older checkout's end shortens the top-level fields and carries `claims` through untouched, so the claim they were filled from takes that end here.
 */
function withOlderEnd(claims: FleetLock[], top: FleetLock): FleetLock[] {
  if (top.endedAt === undefined) return claims;
  return claims.map((claim) => claim.endedAt === undefined && claim.operation === top.operation && claim.holder === top.holder && claim.takenAt === top.takenAt
    ? { ...claim, endedAt: top.endedAt, expiresAt: top.expiresAt } : claim);
}

/** What the remote steps share: the file read as valid claims, or none, or `unreadable` -- as `parseFleetLock` reads it. */
const REMOTE_READ = [
  'const fs = require("fs");',
  'const [path, encoded] = process.argv.slice(1);',
  'const want = JSON.parse(Buffer.from(encoded, "base64").toString());',
  'let claims = []; let unreadable = false;',
  'const whole = (c) => c && typeof c.operation === "string" && typeof c.holder === "string"',
  '  && Number.isFinite(c.takenAt) && Number.isFinite(c.expiresAt) && (c.boxes === undefined || Array.isArray(c.boxes));',
  'try { const file = JSON.parse(fs.readFileSync(path, "utf8"));',
  '  const listed = file && file.claims !== undefined ? file.claims : [file];',
  '  if (whole(file) && Array.isArray(listed) && listed.every(whole)) claims = listed; else unreadable = true;',
  // `withOlderEnd`, over there.
  '  if (!unreadable && file.endedAt !== undefined) for (const c of claims) {',
  '    if (c.endedAt === undefined && c.operation === file.operation && c.holder === file.holder && c.takenAt === file.takenAt) {',
  '      c.endedAt = file.endedAt; c.expiresAt = file.expiresAt; } }',
  '} catch (e) { unreadable = e.code !== "ENOENT"; }',
  'const write = () => { const lock = { ...representative(claims, want.now), claims };',
  '  fs.writeFileSync(path + ".tmp", JSON.stringify(lock, null, 2) + "\\n"); fs.renameSync(path + ".tmp", path); };',
].join(" ");

/** `show(unit)`, null when systemd does not answer; then every claim whose unit's new run is over is ended, as that run's own command would have. */
const REMOTE_END_DEAD_CLAIMS = [
  ' const show = (unit) => { try {',
  '  const text = require("child_process").execFileSync("systemctl", ["show", "-p", "InvocationID", "-p", "ActiveState", "-p", "SubState", unit], { encoding: "utf8" });',
  '  const of = Object.fromEntries(text.split("\\n").map((line) => line.split("=")));',
  '  return of.ActiveState ? of : null; } catch (e) { return null; } };',
  'const over = (c) => { const unit = show(c.unit); return unit !== null && !!unit.InvocationID && unit.InvocationID !== c.earlierInvocation',
  '  && !["activating", "deactivating", "reloading"].includes(unit.ActiveState) && unit.SubState !== "running"; };',
  'const open = (c) => c.expiresAt > want.now && c.endedAt === undefined;',
  'for (const c of claims) { if (open(c) && c.unit && c.earlierInvocation !== undefined && over(c)) {',
  '  c.endedAt = want.now; c.expiresAt = Math.min(c.expiresAt, want.now + want.graceMs); } }',
].join(" ");

/**
 * Take: refused as the header's table says, by a claim that is FRESH and NOT ENDED. A new fleet claim replaces an earlier one of the same operation (a
 * sequence's next attempt, or a re-run after a crash that never ended it), and a run's own earlier claim; ended and expired claims are dropped. A file that cannot
 * be read is REPLACED and says so: it names no operation to protect, and a refusal only an operator with a shell could lift is worse than the overwrite.
 */
/** The claims that refuse nothing new but the start of a run that waited for every deploy to end: a deploy unit that runs with no claim left (A11-1094). */
const REMOTE_DEPLOYS_RUNNING = [
  ' const deploys = () => require("child_process").execFileSync("systemctl", ["list-units", "--no-legend", "--plain",',
  '  "--state=running,activating,deactivating,reloading", "a11y-fleet-deploy.service", "a11y-fleet-deploy-*.service"], { encoding: "utf8" }).trim();',
  'if (want.idle && deploys()) { console.log(JSON.stringify({ taken: false, running: deploys().split("\\n").map((l) => l.trim().split(" ")[0]) })); process.exit(0); }',
].join(" ");

const REMOTE_TAKE = REMOTE_READ + REMOTE_END_DEAD_CLAIMS + REMOTE_DEPLOYS_RUNNING + [
  ' const mine = (c) => c.operation === want.operation && c.holder === want.holder;',
  'const blocks = (c) => open(c) && !mine(c) && (c.boxes ? !want.boxes && !want.waiting',
  '  : !!want.boxes || c.operation !== want.operation);',
  'const held = claims.filter(blocks);',
  'if (held.length) { console.log(JSON.stringify({ taken: false, held: representative(held, want.now) })); process.exit(0); }',
  'const lock = { operation: want.operation, holder: want.holder, takenAt: want.now, expiresAt: want.now + want.longestRunMs };',
  'if (want.boxes) lock.boxes = want.boxes;',
  'if (want.waiting) lock.waiting = true;',
  'const before = claims.find((c) => mine(c) && c.unit === want.unit);',
  'const earlier = before && before.earlierInvocation !== undefined ? before.earlierInvocation : want.unit ? (show(want.unit) || {}).InvocationID : undefined;',
  'if (want.unit) { lock.unit = want.unit; if (earlier !== undefined) lock.earlierInvocation = earlier; }',
  // An ENDED claim goes too: its grace is inside the new claim's own run, except beside a waiting claim, which lapses in seconds.
  'const replaced = (c) => mine(c) || (!want.waiting && (c.endedAt !== undefined || (!want.boxes && !c.boxes && c.operation === want.operation)));',
  'claims = claims.filter((c) => c.expiresAt > want.now && !replaced(c)).concat(lock);',
  'write();',
  'console.log(JSON.stringify({ taken: true, lock, replacedUnreadable: unreadable }));',
].join(" ");

/** End: only the run that made a claim shortens it, and only that claim, so no run ever shortens another's. */
const REMOTE_END = REMOTE_READ + [
  ' const lock = claims.find((c) => c.operation === want.operation && c.holder === want.holder);',
  'if (!lock) { console.log(JSON.stringify({ ended: false })); process.exit(0); }',
  'lock.expiresAt = want.now + want.graceMs; lock.endedAt = want.now;',
  'write();',
  'console.log(JSON.stringify({ ended: true, lock }));',
].join(" ");

/** One remote step: read, decide and write under `flock`, so two operations starting together cannot both win. */
export function lockWriteCommand(path: string, script: string, request: object): string {
  const encoded = Buffer.from(JSON.stringify(request)).toString("base64");
  const file = shellPath(path);
  return `mkdir -p "$(dirname ${file})" && flock ${shellPath(`${path}.lock`)} node -e '${REMOTE_REPRESENTATIVE} ${script}' ${file} ${encoded}`;
}

const isLock = (value: unknown): value is FleetLock => {
  const lock = value as Partial<FleetLock> | null;
  return typeof lock?.operation === "string" && typeof lock.holder === "string"
    && Number.isFinite(lock.takenAt) && Number.isFinite(lock.expiresAt)
    && (lock.endedAt === undefined || Number.isFinite(lock.endedAt))
    && (lock.boxes === undefined || (Array.isArray(lock.boxes) && lock.boxes.every((box) => typeof box === "string")));
};

/** The claims a file's JSON holds -- one, itself, in the older form -- or null when it is not a lock. */
function claimsOf(parsed: unknown): FleetLock[] | null {
  if (!isLock(parsed)) return null;
  const { claims, ...own } = parsed as FleetLock & { claims?: unknown };
  if (claims === undefined) return [own];
  return Array.isArray(claims) && claims.length > 0 && claims.every(isLock) ? claims : null;
}

/** The file's text as a reading at `now`. Empty is `none`; anything that is not a whole lock is `unreadable`, never `none`. */
export function parseFleetLock(text: string, now: number): FleetLockReading {
  if (text.trim() === "") return { state: "none" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { state: "unreadable", detail: `not JSON (${(cause as Error).message})` };
  }
  const listed = claimsOf(parsed);
  const claims = listed && withOlderEnd(listed, parsed as FleetLock);
  if (claims === null) return { state: "unreadable", detail: "JSON without operation, holder, takenAt and expiresAt, in itself and in each of its claims" };
  // Held while ANY claim is unexpired: the representative is one of those whenever there is one.
  const lock = representative(claims, now);
  return { state: lock.expiresAt > now ? "held" : "stale", lock };
}

/**
 * Is the fleet held at `now`? A transport that FAILS is `unreadable` (and `log` says so), never `none`: an
 * unreachable control plane is not an answer that nobody holds the fleet.
 */
export function readFleetLock(now: number, { path = FLEET_LOCK_PATH, transport = sshToControlPlane, log = () => {} }: LockFiles & { log?: (line: string) => void } = {}): FleetLockReading {
  let text: string;
  try {
    text = transport(lockReadCommand(path), { capture: true });
  } catch (cause) {
    const detail = `the fleet lock could not be read (${path}): ${cause instanceof Error ? cause.message : String(cause)}`;
    log(detail);
    return { state: "unreadable", detail };
  }
  const reading = parseFleetLock(text, now);
  if (reading.state === "unreadable") log(`the fleet lock is unreadable (${path}): ${reading.detail}`);
  return reading;
}

function answer(text: string, what: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return parsed;
  } catch (cause) {
    throw new Error(`the fleet lock ${what} answered something that is not JSON: ${JSON.stringify(text.slice(0, 200))}`, { cause });
  }
  throw new Error(`the fleet lock ${what} answered a JSON value that is not an object: ${JSON.stringify(text.slice(0, 200))}`);
}

/**
 * Take the lock for `operation`, which `longestRunMs` bounds: the caller derives that from the play's own ceiling
 * (`PLAYBOOK_TIMEOUT_MS`), so this file copies no run length. THROWS when the control plane cannot be asked, because
 * a lock that was not written must never read as one that was.
 */
export function takeFleetLock({ operation, longestRunMs, now, holder = lockHolder(), boxes, unit, waiting, idle, path = FLEET_LOCK_PATH, transport = sshToControlPlane }:
  { operation: string; longestRunMs: number; now: number; holder?: string; boxes?: string[]; unit?: string; waiting?: boolean;
    /** Refuse also while a deploy unit runs, whatever the claims say: for a fleet run that waited for them. */ idle?: boolean } & LockFiles): TakeOutcome {
  if (unit !== undefined && !/^[\w.-]+$/.test(unit)) throw new Error(`not a unit name: ${unit}`);
  const request = { operation, holder, now, longestRunMs, boxes, unit, waiting, idle, graceMs: LOCK_GRACE_MS };
  const said = answer(transport(lockWriteCommand(path, REMOTE_TAKE, request), { capture: true }), "take");
  if (said.taken === true && isLock(said.lock)) return { taken: true, lock: said.lock, replacedUnreadable: said.replacedUnreadable === true };
  if (said.taken === false && isLock(said.held)) return { taken: false, held: said.held };
  if (said.taken === false && Array.isArray(said.running)) {
    const running = said.running.map(String);
    return { taken: false, held: { operation: "deploy.yml", holder: running.join(", "), takenAt: now, expiresAt: now, running } };
  }
  throw new Error(`the fleet lock take answered neither taken nor refused: ${JSON.stringify(said).slice(0, 200)}`);
}

/**
 * THE OPERATION'S UNIT ENDED (any exit): shorten the lock to `now + graceMs` and mark it ended, never clear it, so the
 * next attempt of a sequence meets awake boxes and a finished sequence lets go on its own. Only the holder that took
 * it can; `ended: false` is a claim that is gone or another run's.
 */
export function expireFleetLock({ operation, now, holder = lockHolder(), graceMs = LOCK_GRACE_MS, path = FLEET_LOCK_PATH, transport = sshToControlPlane }:
  { operation: string; now: number; holder?: string; graceMs?: number } & LockFiles): { ended: boolean; lock?: FleetLock } {
  const said = answer(transport(lockWriteCommand(path, REMOTE_END, { operation, holder, now, graceMs }), { capture: true }), "end");
  if (said.ended === true && isLock(said.lock)) return { ended: true, lock: said.lock };
  if (said.ended === false) return { ended: false };
  throw new Error(`the fleet lock end answered neither ended nor not: ${JSON.stringify(said).slice(0, 200)}`);
}

/** The refusal's words: who holds the fleet, until when, and that it clears itself. Starts `REFUSING`, as `runApplyChild` reads it. */
export function fleetLockRefusal({ held, wanted, now }: { held: FleetLock; wanted: string; now: number }): string {
  if (held.running) return `REFUSING ${wanted}: ${held.running.join(", ")} still runs, and a run over the whole fleet does not start beside a deploy.`;
  const minutes = Math.max(1, Math.ceil((held.expiresAt - now) / MS_PER_MINUTE));
  const of = held.boxes ? ` of ${held.boxes.join(", ")}` : "";
  const how = held.waiting ? "it waits for the deploys of named boxes to end" : "that operation has not ended";
  return `REFUSING ${wanted}: the fleet lock is held by ${held.operation}${of} (taken by ${held.holder} at `
    + `${new Date(held.takenAt).toISOString()}), and ${how}. It stops counting at `
    + `${new Date(held.expiresAt).toISOString()} (in ${minutes} min) on its own; or end it. A different fleet `
    + "operation does not start under one that is still walking the boxes.";
}
