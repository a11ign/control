import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inventoryPathFor } from "../control-plane-fleet.ts";
import { inventoryHosts } from "../fleet-discover.ts";
import { leaveOutParked } from "../fleet-parked.ts";
import { wakeFleet } from "../fleet-wake.ts";
import type { WakeResult, WakeTarget } from "../fleet-wake.ts";
import { ledgerOnThisHost } from "./booking.ts";
import { FREEZE_DAY_PATH, afterFiring, dayExitCode, dayLines, isObject, leftToFreeze, openDay, parseFreezeDay, stringLists, strings } from "./freeze-day.ts";
import type { Firing, FreezeDay, MissWhy } from "./freeze-day.ts";
import type { LeaseLedger } from "./ledger.ts";
import { LEASE_GRACE_MS, RENEW_EVERY_MS } from "./types.ts";

/**
 * THE DAILY FREEZE, BOOKED (A11-244, under A11-205's docs/adr/0001) AND TRIED EVERY HOUR (A11-835). `a11y-fleet-freeze-daily.service` runs this from 04:11 to 23:11.
 * A firing works on the working boxes not yet frozen today, and with none left it touches nothing. `freeze-day.ts` keeps the day and decides what is a failure.
 *
 * It takes an exclusive `maintain` lease on each box first, so the freeze never lands in the middle of a capture, and it never holds a box a job is waiting for longer
 * than its own work. It queues one waiter per box as of the DAY's first firing, so a job queued before that is served first and one queued after it waits behind the
 * freeze's turn. Then, every 30 s, it takes the boxes it can have, runs `freeze.yml --limit <those>` on them as one batch, and lets each go as the batch ends.
 *
 * A BOX THAT IS OFF IS WOKEN, but only after the play has said it cannot reach it and no box that is up is left to freeze: a wake takes up to five minutes. It keeps its
 * lease from the wake to the end of its play, so auto-off leaves it on, and powers it off afterwards. A box that does not wake gives its lease and its place back at once,
 * so no job waits behind it, and the next firing tries again. A parked box is not leased, woken or frozen.
 *
 * EVERY WAIT HAS AN END. After 45 minutes the firing stops waiting for leases, and the next one goes on.
 *
 * It runs only `ansible-playbook freeze.yml`, with `--limit` and one extra var (where the batch writes its record), so everything `freeze.yml` does and
 * refuses is unchanged. `no-scheduled-install.test.ts` reads this file and holds that no other program or playbook is named in it.
 */
export const DEADLINE_MS = 45 * 60_000;
export const POLL_MS = 30_000;
/** A batch the play gave no verdict on is tried again this long after, until the deadline. */
export const RETRY_AFTER_MS = 10 * 60_000;
/** One `ansible-playbook freeze.yml` batch is killed after this, so a hung play cannot outlast the unit and be cut by systemd with no record. */
export const BATCH_TIMEOUT_MS = 90 * 60_000;
/** What a batch is expected to take per run, for the estimated start of a job that waits behind it. */
export const BATCH_ESTIMATE_MS = 10 * 60_000;

/** What `freeze.yml` says of a batch: its record, cut to what the day needs. */
type BatchRecord = { frozen: string[]; putBack: Record<string, string[]>; unreachable: string[]; failed: string[] };
type Batch = { status: number | null; record: BatchRecord | null };

export type FreezeDeps = {
  ledger: LeaseLedger;
  /** The boxes to freeze in this firing: each comes back in `frozen` or in `unfrozen`. */
  boxes: string[];
  /** Runs `freeze.yml` on these boxes and says how it ended. The batch writes its own record to `recordPath`. */
  runPlaybook: (boxes: string[], recordPath: string) => Promise<number | null>;
  /** Wakes these boxes, and says why for each one that is still not up. */
  wake: (boxes: string[]) => Promise<Record<string, string>>;
  /** Where the firing stands in the queue: the day's first firing. Absent: now. */
  queuedAt?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Calls `renew` on a clock until the returned function is called; a test supplies its own. */
  heartbeat?: (renew: () => void) => () => void;
  deadlineMs?: number;
  pollMs?: number;
  log?: (line: string) => void;
};

/** A batch's record as `freeze.yml` wrote it, or `null` when it is missing or is not that shape (the play stopped before it wrote one). */
export function batchRecordOf(text: string | null): BatchRecord | null {
  if (text === null) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return null; }
  if (!isObject(parsed) || typeof parsed.checkedAt !== "string") return null;
  return { frozen: strings(parsed.frozen), putBack: stringLists(parsed.putBack), unreachable: strings(parsed.unreachable), failed: strings(parsed.failed) };
}

const sleepFor = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const everyRenewal = (renew: () => void): (() => void) => { const timer = setInterval(renew, RENEW_EVERY_MS); return () => clearInterval(timer); };

const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** One box's place in the freeze's run: its waiter id, and what the last take said about who is in the way. */
class Booking {
  private readonly waiting = new Map<string, string>();
  /** Box -> why the ledger refused to queue it, while it does: a better answer than "not in the queue". */
  private readonly faults = new Map<string, string>();
  private readonly ledger: LeaseLedger;
  private readonly holder: string;
  private readonly queuedAt: number;

  private readonly log: (line: string) => void;

  constructor(ledger: LeaseLedger, holder: string, queuedAt: number, log: (line: string) => void) {
    this.ledger = ledger;
    this.holder = holder;
    this.queuedAt = queuedAt;
    this.log = log;
  }

  /**
   * A ledger call that a locked or unreadable ledger refuses is "not now": the next poll asks again. It is never silent, because a ledger that fails for
   * good (no permission on its directory) would otherwise read as a long wait for a lease nobody holds.
   */
  private tried(what: string, call: () => void): string | null {
    try { call(); return null; } catch (cause) { this.log(`freeze: ${what}: ${messageOf(cause)}`); return messageOf(cause); }
  }

  idOf(box: string): string { return `${this.holder}:${box}`; }

  /**
   * Every poll puts every waiting box in the queue again. Asking twice keeps the place (the position is `enqueuedAt`, the day's first firing), and it refreshes the
   * entry, so a waiter the ledger dropped as stale, or that a locked ledger never took, is back in its place on the next poll.
   */
  enqueue(boxes: string[]): void {
    for (const box of boxes) {
      const fault = this.tried(`could not queue ${box}`, () => this.ledger.enqueue({ id: this.idOf(box), holder: this.holder, kind: "maintain", label: "fleet-freeze-daily",
        want: { named: [box] }, enqueuedAt: this.queuedAt, ttlMs: LEASE_GRACE_MS }));
      if (fault === null) this.faults.delete(box); else this.faults.set(box, fault);
    }
  }

  /** The boxes of `pending` the freeze holds after this call: each taken whole, or not at all, with who is in the way noted. */
  takeFree(pending: string[], now: number): string[] {
    return pending.filter((box) => {
      try {
        const took = this.ledger.take(this.idOf(box), [box], { ttlMs: LEASE_GRACE_MS, expectedEnd: now + BATCH_ESTIMATE_MS });
        if (took.taken) this.waiting.delete(box); else this.waiting.set(box, took.heldBy[box]?.join(", ") ?? took.reason);
        return took.taken;
      } catch (cause) {
        this.waiting.set(box, messageOf(cause));
        return false;
      }
    });
  }

  renew(boxes: string[]): void {
    for (const box of boxes) this.tried(`could not renew ${box}`, () => this.ledger.renew(this.idOf(box), { ttlMs: LEASE_GRACE_MS }));
  }

  release(boxes: string[]): void {
    for (const box of boxes) this.tried(`could not release ${box}`, () => this.ledger.releaseAll(this.idOf(box)));
  }

  /** Who or what the box was last refused for, or null when nothing was in the way. */
  blockedBy(box: string): string | null { return this.faults.get(box) ?? this.waiting.get(box) ?? null; }
}

/** What the firing needs once its defaults are filled in. */
type Run = Required<Pick<FreezeDeps, "runPlaybook" | "wake" | "now" | "sleep" | "pollMs" | "log">> & { booking: Booking };

/**
 * Where the firing stands: the boxes still to freeze, which of them the play could not reach (`silent`: to be woken first), the ones on a batch now, the ones a play
 * gave no verdict on (box -> how it ended), and what is settled.
 */
type Progress = { pending: Set<string>; silent: Set<string>; running: Set<string>; noVerdict: Map<string, string>; retryAt: Map<string, number>; firing: Firing };

const unfrozen = (progress: Progress, box: string, why: MissWhy, reason: string): void => { progress.firing.unfrozen[box] = { why, reason }; };

/** One round: freeze the boxes that are up and free as a batch; with none, wake the free silent ones and freeze those; with none of either, wait one poll. */
async function freezeRound(run: Run, progress: Progress): Promise<void> {
  const due = [...progress.pending].filter((box) => (progress.retryAt.get(box) ?? 0) <= run.now());
  const up = take(run, progress, due.filter((box) => !progress.silent.has(box)));
  if (up.length > 0) return holding(run, progress, up, () => freezeBatch(run, progress, up));
  const silent = take(run, progress, due.filter((box) => progress.silent.has(box)));
  if (silent.length > 0) return holding(run, progress, silent, () => wakeAndFreeze(run, progress, silent));
  await run.sleep(run.pollMs);
}

/** Queue `boxes`, and move the ones that are free from pending to running. */
function take(run: Run, progress: Progress, boxes: string[]): string[] {
  run.booking.enqueue(boxes);
  const taken = run.booking.takeFree(boxes, run.now());
  for (const box of taken) { progress.pending.delete(box); progress.running.add(box); }
  return taken;
}

/** Let `boxes` go once `work` is over, however it ends. */
async function holding(run: Run, progress: Progress, boxes: string[], work: () => Promise<void>): Promise<void> {
  await work().finally(() => letGo(run, progress, boxes));
}

function letGo(run: Run, progress: Progress, boxes: string[]): void {
  run.booking.release(boxes);
  for (const box of boxes) progress.running.delete(box);
}

async function wakeAndFreeze(run: Run, progress: Progress, boxes: string[]): Promise<void> {
  run.log(`freeze: ${boxes.join(", ")} leased, waking`);
  const asleep = await run.wake(boxes);
  const down = boxes.filter((box) => box in asleep);
  for (const box of down) unfrozen(progress, box, "not-reached", asleep[box]!);
  letGo(run, progress, down);
  const woken = boxes.filter((box) => !(box in asleep));
  if (woken.length > 0) await freezeBatch(run, progress, woken);
}

async function freezeBatch(run: Run, progress: Progress, boxes: string[]): Promise<void> {
  run.log(`freeze: ${boxes.join(", ")} leased, freezing`);
  const batch = await runBatch(boxes, run.runPlaybook);
  for (const [box, levers] of Object.entries(batch.record?.putBack ?? {})) progress.firing.putBack[box] = [...(progress.firing.putBack[box] ?? []), ...levers];
  const verdict = verdictOf(batch);
  if ("none" in verdict) return tryLater(run, progress, boxes, verdict.none);
  for (const box of boxes) settle(progress, box, verdict);
}

/**
 * What a play said of its boxes, or why it said nothing. The verdict is the record's: a play that wrote none refused before it froze anything (its `patch`-running
 * guard, say) or died, and one that failed for a reason no box explains is not believed about the boxes it calls frozen.
 */
function verdictOf({ status, record }: Batch): BatchRecord | { none: string } {
  if (record === null) return { none: `the play wrote no record (exit ${status})` };
  if (status !== 0 && record.unreachable.length === 0 && record.failed.length === 0) return { none: `the play failed (exit ${status}) and its record names no box for it` };
  return record;
}

function settle(progress: Progress, box: string, record: BatchRecord): void {
  progress.noVerdict.delete(box);
  if (record.failed.includes(box)) return unfrozen(progress, box, "not-held", "a lever or the Copilot eviction did not hold");
  if (record.frozen.includes(box)) { progress.firing.frozen.push(box); return; }
  if (!record.unreachable.includes(box)) return unfrozen(progress, box, "no-verdict", "the play's record does not name it");
  if (progress.silent.has(box)) return unfrozen(progress, box, "not-reached", "it answered the wake, and the play could not connect to it");
  progress.silent.add(box);
  progress.pending.add(box);
}

function tryLater(run: Run, progress: Progress, boxes: string[], why: string): void {
  run.log(`freeze: no verdict on ${boxes.join(", ")}: ${why}; trying again in ${RETRY_AFTER_MS / 60_000} minutes`);
  for (const box of boxes) {
    progress.pending.add(box);
    progress.noVerdict.set(box, why);
    progress.retryAt.set(box, run.now() + RETRY_AFTER_MS);
  }
}

/** What the deadline left: a box with no verdict, one somebody else holds (a silent one too: a job may have woken it since), or one there was no time to wake. */
function closeOut(run: Run, progress: Progress): Firing {
  const left = [...progress.pending];
  run.booking.release(left);
  for (const box of left) {
    const why = progress.noVerdict.get(box);
    const holder = run.booking.blockedBy(box);
    if (why !== undefined) unfrozen(progress, box, "no-verdict", why);
    else if (holder === null && progress.silent.has(box)) unfrozen(progress, box, "not-reached", "it did not answer, and there was no time left to wake it");
    else unfrozen(progress, box, "never-free", holder ?? "it was never offered a turn");
  }
  return progress.firing;
}

/** One firing. Every dependency is injected, so a test drives it with a fake `ansible-playbook`, a clock and a ledger in a temp directory. */
export async function runFiring(deps: FreezeDeps): Promise<Firing> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const log = deps.log ?? (() => {});
  const booking = new Booking(deps.ledger, `fleet-freeze:${new Date(startedAt).toISOString()}`, deps.queuedAt ?? startedAt, log);
  const run: Run = { booking, runPlaybook: deps.runPlaybook, wake: deps.wake, now, sleep: deps.sleep ?? sleepFor, pollMs: deps.pollMs ?? POLL_MS, log };
  const progress: Progress = { pending: new Set(deps.boxes), silent: new Set(), running: new Set(), noVerdict: new Map(), retryAt: new Map(), firing: { frozen: [], putBack: {}, unfrozen: {} } };
  const deadline = startedAt + (deps.deadlineMs ?? DEADLINE_MS);
  const stopRenewing = (deps.heartbeat ?? everyRenewal)(() => booking.renew([...progress.pending, ...progress.running]));
  try {
    while (progress.pending.size > 0 && now() < deadline) await freezeRound(run, progress);
  } finally {
    stopRenewing();
  }
  return closeOut(run, progress);
}

async function runBatch(boxes: string[], runPlaybook: FreezeDeps["runPlaybook"]): Promise<Batch> {
  const dir = mkdtempSync(join(tmpdir(), "fleet-freeze-"));
  const recordPath = join(dir, "record.json");
  try {
    const status = await runPlaybook(boxes, recordPath);
    return { status, record: batchRecordOf(readOrNull(recordPath)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readOrNull(path: string): string | null {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * The real `runPlaybook`: `freeze.yml` on `boxes`, from `ansible/` (the unit's `ANSIBLE_CONFIG=ansible.cfg` is relative to it), its output going to the journal.
 * It resolves with the play's exit status, or `null` when the play could not start or was killed (a signal, or `timeoutMs` passing). The program, the
 * directory and the timeout are arguments only so a test can run a stand-in; `main` uses the defaults.
 */
export function playbookRunner({ program = "ansible-playbook", cwd = join(ROOT, "ansible"), timeoutMs = BATCH_TIMEOUT_MS }: { program?: string; cwd?: string; timeoutMs?: number } = {}): FreezeDeps["runPlaybook"] {
  return (boxes, recordPath) => new Promise((resolve) => {
    const child = spawn(program, ["freeze.yml", "--limit", boxes.join(","), "-e", `freeze_record_path=${recordPath}`], { cwd, stdio: "inherit" });
    const hung = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("error", () => { clearTimeout(hung); resolve(null); });
    child.on("close", (status) => { clearTimeout(hung); resolve(status); });
  });
}

/** The states of a wake after which Windows is not up. In every other one it is, and the freeze needs only that: the worker may be busy, or never get ready. */
const NOT_UP = ["no-answer", "no-mac", "moved"];

/**
 * The real `wake`: each box by itself, so one whose packet cannot be sent does not lose the others. The reasons reach the board and the records, which hold no address,
 * so a wake's own words, which do, go to the journal only.
 */
export function wakerOf(targets: WakeTarget[], log: (line: string) => void, wake: typeof wakeFleet = wakeFleet): FreezeDeps["wake"] {
  const wakeOne = async (box: string): Promise<[string, string][]> => {
    const target = targets.find(({ name }) => name === box);
    if (target === undefined) return [[box, "it is not in the inventory"]];
    try {
      const results: WakeResult[] = await wake([target], { log });
      const down = results.filter(({ state }) => NOT_UP.includes(state));
      for (const { state, detail } of down) log(`freeze: ${box} did not wake (${state}): ${detail ?? "no detail"}`);
      return down.map(({ state }) => [box, `it did not wake (${state})`]);
    } catch (cause) {
      log(`freeze: the wake of ${box} failed: ${messageOf(cause)}`);
      return [[box, "the wake could not be sent"]];
    }
  };
  return async (boxes) => Object.fromEntries((await Promise.all(boxes.map(wakeOne))).flat());
}

function writeDay(path: string, day: FreezeDay): void {
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify(day, null, 2)}\n`);
  renameSync(partial, path);
}

/** The day so far. A file that is there and cannot be read is said, and today starts again: every box is then frozen again, which harms none. */
function readDay(path: string, log: (line: string) => void): FreezeDay | null {
  if (!existsSync(path)) return null;
  const day = parseFreezeDay(readOrNull(path) ?? "");
  if (day === null) log(`freeze: ${path} could not be read, so the boxes it said were missed and the put-back count are lost; today starts again`);
  return day;
}

type FiringDeps = Omit<FreezeDeps, "boxes" | "queuedAt" | "now" | "log"> & { working: string[]; parked: string[]; dayPath: string; now: () => number; log: (line: string) => void };

/** One firing of the timer: open the day, freeze what is left of it, write it down, and say the verdict. Returns the exit code. */
export async function fire({ working, parked, dayPath, ...deps }: FiringDeps): Promise<number> {
  const startedAt = new Date(deps.now());
  const opened = openDay(readDay(dayPath, deps.log), { working, parked, at: startedAt });
  const boxes = leftToFreeze(opened, working);
  if (boxes.length === 0) deps.log("freeze: every working box has been frozen today, nothing to do");
  const firing = await runFiring({ ...deps, boxes, queuedAt: Date.parse(opened.startedAt) });
  const day = afterFiring(opened, firing, { startedAt, endedAt: new Date(deps.now()) });
  writeDay(dayPath, day);
  for (const line of dayLines(day, working)) deps.log(`freeze: ${line}`);
  return dayExitCode(day, working, startedAt);
}

async function main(): Promise<void> {
  const declared = inventoryHosts(readFileSync(inventoryPathFor(), "utf8"));
  if (declared.length === 0) {
    // `ansible-playbook` exits 0 on zero hosts, so a daily run could "pass" having frozen nothing.
    process.stderr.write("freeze: no workers in inventory.yml, nothing was frozen\n");
    process.exitCode = 2;
    return;
  }
  const log = (line: string): void => { process.stdout.write(`${line}\n`); };
  const { usable } = leaveOutParked(declared);
  process.exitCode = await fire({ ledger: ledgerOnThisHost(log), working: usable.map(({ name }) => name), parked: declared.filter(({ parked }) => parked).map(({ name }) => name),
    dayPath: join(ROOT, FREEZE_DAY_PATH), runPlaybook: playbookRunner(), wake: wakerOf(usable, log), now: Date.now, log });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
