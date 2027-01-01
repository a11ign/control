// @ts-check
/**
 * THE FLEET AGAINST ITS MANIFEST, READ ON A CLOCK AND AT USE TIME (A11-205, docs/adr/0001).
 *
 * `fleet:status` compares every box with `deploy-pins.json` (`driftOf`) and prints the whole table. This is the same reading without the table: it asks each
 * box what it runs, names every difference (the box, the field, what it has, what the manifest wants), and can write the answer down. Three things use it:
 *
 *   - `a11y-fleet-drift.timer` runs it every hour on the control plane with `--record`. It READS and changes nothing: it installs nothing, wakes nothing and
 *     restarts nothing, so `no-scheduled-install.test.ts` lets its unit run. A box that is asleep is unread, not a difference.
 *   - `lab:job` reads the workers a capture job needs just before it dispatches (`driftingBoxes`) and leaves the ones that differ out of the pool.
 *   - `fleet:patch` ends its run with it (`readFleetDrift`): the deliberate upgrade is not done until every box reads back as the manifest.
 *
 * ## The record (`runs/fleet-drift.json`), and what reads it
 *
 * `fleet-watch` on the agents host copies it to `runs/fleet-drift-mirror.json`, and agent-org's `incident:fleet-drift` reads that mirror to tell the chairman's
 * announcement channel. So it holds NAMES AND VERSIONS, never an address. `firstSeenAt` is when the current run of differences began (carried from the
 * previous record while it lasts), so the incident's hold-down counts from the first sighting and not from the latest hour.
 *
 * ## A difference that goes to sleep is still a difference
 *
 * The idle-off timer powers workers off, and the hourly read never wakes one. A box seen off the manifest and unreadable on the next hour has not been shown
 * back on it, so its last differences are CARRIED into the new record (`carried: true`) until it answers and agrees, or the manifest moves. Without this the
 * incident would resolve itself the first night the box slept.
 *
 * ## What is not drift, and when a difference fails the unit (A11-835)
 *
 * A PARKED box (`fleet-parked.ts`) is not asked and not counted: the record names it in `parked`. A difference made by a trial somebody owns stays in `differences`,
 * marked `trial: "<owner>"`: the job service reads that list to keep ordinary jobs off the box, from its own older checkout, so it must not move elsewhere. A marked
 * difference neither fails the check nor starts `firstSeenAt`. Each difference carries `since`. The unit (`--record`) fails for one that is `OFF_BUILD_OVERDUE_MS` old,
 * because `fleet:deploy --trial` records its trial only after its last box; a person's `fleet:drift` fails at once.
 *
 * `--record` runs only where the lease ledger can be kept, which is the control plane (A11-1255): elsewhere a record has no reader, and its boxes were read
 * with no lease.
 */
import { leaveOutParked } from "./fleet-parked.ts";
import type { Parked } from "./fleet-parked.ts";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { configuredWorkers, refuseUnknownFlags } from "./worker-fleet-carried.ts";
import { inventoryHosts } from "./fleet-discover.ts";
import { inventoryPathFor, readControlPlaneFleet } from "./control-plane-fleet.ts";
import { driftOf, fleetToProbe, inventoryName, probeWorker } from "./fleet-status.ts";
import type { Difference, Expectation, FleetDrift, WorkerProbe } from "./fleet-status.ts";
import { DRIFT_FIELDS, readExpectedFleet } from "./fleet-pins.ts";
import type { ExpectedFleet } from "./fleet-pins.ts";
import { bookReads, ledgerOnThisHost } from "./fleet-leases/booking.ts";
import type { LeaseLedger } from "./fleet-leases/ledger.ts";
import { ledgerDirFromEnv } from "./fleet-leases/paths.ts";
import { FREEZE_DAY_PATH, isObject, parseFreezeDay, stringLists, strings } from "./fleet-leases/freeze-day.ts";
import type { FreezeDay } from "./fleet-leases/freeze-day.ts";
import { OFF_BUILD_OVERDUE_MS } from "./fleet-since.ts";
import { NO_TRIALS, TRIAL_FIELDS, excuseTrials, notByTrial, workerCodeOf } from "./fleet-trials.ts";
import type { TrialReading } from "./fleet-trials.ts";
import { trialReadingHere } from "./fleet-trials-here.ts";

refuseUnknownFlags(["--json", "--record"], { entry: import.meta.url, command: "npm run fleet:drift" });

/** Relative to the working directory, as `fleet-watch`'s other records are: the unit's `WorkingDirectory` is control's checkout on the plane. */
export const FLEET_DRIFT_PATH = "runs/fleet-drift.json";

/** The port every worker serves `/health` on (`a11y_port`; `lab-job.yml` asserts the same). */
const WORKER_PORT = 8765;

/**
 * A difference as the record keeps it: `carried` is true when it could not be read again this hour (the box did not answer, or the manifest could not
 * be read) and is the last known one, and `since` is when this check first saw it.
 */
export type RecordedDifference = Difference & { carried: boolean; since: string; };

/** The freeze's day (`freeze-day.ts`), cut to what an announcement needs. A box in one of the lists is not frozen yet; one in `missed` is a failure. */
export type FreezeRun = {
  checkedAt: string; putBack: Record<string, string[]>; unreachable: string[]; failed: string[];
  /** Box -> who still held it when the last firing stopped waiting. */
  leased: Record<string, string>;
  /** Box -> how the play ended that gave no verdict on it. */
  unfinished: Record<string, string>;
  /** Box -> since when the freeze has owed it, and why. */
  missed: Record<string, string>;
};

export type DriftRecord = {
  checkedAt: string;
  /** When the current run of drift began, or `null` when there is none. Carried from the previous record while the run lasts. A trial's differences do not count. */
  firstSeenAt: string | null;
  /** What the manifest wants of every box, or `null` when it could not be read. */
  expected: ExpectedFleet | null;
  /** Why `expected` is `null`: a check with no expectation passes every box, so this fails the check. */
  unreadable: string | null;
  reachable: number;
  total: number;
  /** The boxes that did not answer: unread, not a difference. */
  unreachable: string[];
  differences: RecordedDifference[];
  /** The freeze's day, so one record says everything about the freeze. `null` when it has not run on this host. */
  freeze: FreezeRun | null;
  /**
   * The unreachable boxes whose last known state was lost because the previous record EXISTED and could not be read (a missing one is a first run, not a loss).
   * A box that did not answer cannot be vouched for without it, so a non-empty list fails the check as a difference does. The loss lasts until the box answers
   * (a box that is still silent stays listed in the next record), and ends there. Empty when nothing was lost.
   */
  carryLost: string[];
  /**
   * The boxes this reading did not ask because a `maintain` lease held them (A11-244), with who held them. They are also in `unreachable`: unread, not a
   * difference, and their last differences are carried. Empty when nothing was held.
   */
  skipped: Record<string, string>;
  /** The boxes this reading set out to read, silent and held ones included: a box in no other list and not here was never compared. Empty in an older record. */
  asked: string[];
  /** The boxes kept out of the fleet on purpose (`a11y_parked`). They were not asked, and are in no other list or count here. */
  parked: string[];
  /** The boxes with a trial record at this reading, owned or not: one that is gone from the next reading's trials was put back. */
  trialBoxes: string[];
  /** Why a trial excused nothing on a box that differs, or why no trial could be read. Empty when every trial was honoured or there is none. */
  trialRefusals: string[];
};

const stringMap = (value: unknown): Record<string, string> =>
  (isObject(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {});

const freezeRunOf = ({ checkedAt, putBack, unreachable, failed, leased, unfinished, missed }: FreezeDay): FreezeRun => ({ checkedAt, putBack, unreachable, failed, leased, unfinished,
  missed: Object.fromEntries(Object.entries(missed).map(([box, { since, reason }]) => [box, `since ${since}: ${reason}`])) });

/** The freeze as an earlier drift record carried it; `null` when it is not that shape. */
function freezeRunFrom(parsed: unknown): FreezeRun | null {
  if (!isObject(parsed) || typeof parsed.checkedAt !== "string") return null;
  return { checkedAt: parsed.checkedAt, putBack: stringLists(parsed.putBack), unreachable: strings(parsed.unreachable), failed: strings(parsed.failed),
    leased: stringMap(parsed.leased), unfinished: stringMap(parsed.unfinished), missed: stringMap(parsed.missed) };
}

/** JSON text that may be missing or not JSON, as a value: `undefined` is "no record", never a crash. */
function parsedOrUndefined(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The freeze out of its day's text, or `null` when that is missing or not a day. */
export function parseFreezeRun(text: string | null): FreezeRun | null {
  const day = text === null ? null : parseFreezeDay(text);
  return day === null ? null : freezeRunOf(day);
}

/** One recorded difference, or none when it is not one. An entry from before `since` was kept is as old as its record's run of differences (`seenAt`). */
function recordedDifferenceFrom(entry: Record<string, unknown>, seenAt: string): RecordedDifference[] {
  if (typeof entry.box !== "string" || typeof entry.wants !== "string" || !DRIFT_FIELDS.some((field) => field === entry.field)) return [];
  return [{ box: entry.box, field: entry.field as RecordedDifference["field"], has: typeof entry.has === "string" ? entry.has : null, wants: entry.wants,
    carried: entry.carried === true, since: typeof entry.since === "string" ? entry.since : seenAt,
    ...(typeof entry.trial === "string" ? { trial: entry.trial } : {}) }];
}

/** A previous record, or `null` when the file is missing or is not one. Only what carrying needs is checked. */
export function parseDriftRecord(text: string | null): DriftRecord | null {
  const parsed = parsedOrUndefined(text);
  if (!isObject(parsed) || typeof parsed.checkedAt !== "string" || !Array.isArray(parsed.differences)) return null;
  const { checkedAt } = parsed;
  const firstSeenAt = typeof parsed.firstSeenAt === "string" ? parsed.firstSeenAt : null;
  const differences = parsed.differences.filter(isObject).flatMap((entry) => recordedDifferenceFrom(entry, firstSeenAt ?? checkedAt));
  const expected = isObject(parsed.expected) && DRIFT_FIELDS.every((field) => typeof (parsed.expected as Record<string, unknown>)[field] === "string")
    ? parsed.expected as ExpectedFleet : null;
  return { checkedAt, firstSeenAt, expected,
    unreadable: typeof parsed.unreadable === "string" ? parsed.unreadable : null,
    reachable: Number(parsed.reachable) || 0, total: Number(parsed.total) || 0, unreachable: strings(parsed.unreachable), differences,
    freeze: freezeRunFrom(parsed.freeze), carryLost: strings(parsed.carryLost), skipped: stringMap(parsed.skipped),
    asked: strings(parsed.asked), parked: strings(parsed.parked), trialBoxes: strings(parsed.trialBoxes), trialRefusals: strings(parsed.trialRefusals) };
}

const sameExpectation = (a: ExpectedFleet | null, b: ExpectedFleet | null): boolean =>
  a !== null && b !== null && DRIFT_FIELDS.every((field) => a[field] === b[field]);

const isFailing = (record: Pick<DriftRecord, "differences" | "unreadable" | "carryLost">): boolean =>
  notByTrial(record.differences).length > 0 || record.unreadable !== null || record.carryLost.length > 0;

/**
 * When each difference was first seen: the previous record's `since` while the box still differs in that field. A deploy moves a box's worker code, and with it
 * the two fields a trial may change, so those start again when the code moves: a second trial's deploy would otherwise read as hours of drift until it is recorded.
 */
function sinceOf(difference: Difference, { current, expected, previous, checkedAt }: {
  current: Difference[]; expected: ExpectedFleet | null; previous: DriftRecord | null; checkedAt: string;
}): string {
  const before = previous?.differences.find(({ box, field }) => box === difference.box && field === difference.field);
  if (!previous || !before) return checkedAt;
  if (!TRIAL_FIELDS.includes(difference.field)) return before.since;
  const codeNow = workerCodeOf(difference.box, current, expected?.["Worker code"] ?? null);
  const codeBefore = workerCodeOf(difference.box, previous.differences, previous.expected?.["Worker code"] ?? null);
  return codeNow === codeBefore ? before.since : checkedAt;
}

/**
 * The previous differences that this reading could not refresh: those of a box that did not answer, while the manifest is the same one; or all of them when the
 * manifest could not be read, since nothing was compared. The fields a trial may change go when the box's trial record has: only a put-back that read the box back on the
 * manifest clears a record (`afterPutBack`), and auto-off may power that box down before the next hour.
 */
function unrefreshed({ previous, drift, asked, unreachable, trialBoxes }: {
  previous: DriftRecord | null; drift: FleetDrift; asked: string[]; unreachable: string[]; trialBoxes: string[];
}): RecordedDifference[] {
  if (previous === null) return [];
  const isPutBack = ({ box, field }: RecordedDifference) => TRIAL_FIELDS.includes(field) && previous.trialBoxes.includes(box) && !trialBoxes.includes(box);
  const boxes = drift.unreadable !== null ? asked : sameExpectation(previous.expected, drift.expected) ? unreachable : [];
  return previous.differences.filter((difference) => boxes.includes(difference.box) && !isPutBack(difference)).map(asCarried);
}

/** A last known difference. Its old trial mark is left behind: the trial is judged again at every reading. */
const asCarried = ({ box, field, has, wants, since }: RecordedDifference): RecordedDifference => ({ box, field, has, wants, since, carried: true });

/**
 * The record of one reading. Pure: the clock, the previous record and the freeze run are arguments.
 *
 * - `differences` are this reading's, plus the previous ones it could not refresh (carried, `unrefreshed`), unless the manifest has moved since: a
 *   difference against a manifest that was edited is a different fact, and the box is read again against the new one.
 * - `firstSeenAt` is the previous record's while both readings have a failure (drift, or a manifest that cannot be read), and `now` when this one
 *   begins a run; `null` when there is no failure.
 * - `trials` marks what a trial made on purpose. A caller that gives none has nothing excused.
 */
export function driftRecordOf({ drift, probes, previous, previousUnreadable = false, freeze, trials = NO_TRIALS, now }: {
  drift: FleetDrift; probes: WorkerProbe[]; previous: DriftRecord | null; previousUnreadable?: boolean; freeze: FreezeRun | null; trials?: TrialReading; now: Date;
}): DriftRecord {
  const unreachable = probes.filter((probe) => !probe.reachable).map((probe) => inventoryName(probe.name))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const checkedAt = now.toISOString();
  const current: RecordedDifference[] = drift.differences.map((difference) => ({ ...difference, carried: false,
    since: sinceOf(difference, { current: drift.differences, expected: drift.expected, previous, checkedAt }) }));
  // An unread trial file is not a put-back: the boxes last known to be on a trial still are.
  const trialBoxes = "records" in trials.trials ? trials.trials.records.map(({ box }) => box) : previous?.trialBoxes ?? [];
  const carried = unrefreshed({ previous, drift, asked: probes.map(({ name }) => inventoryName(name)), unreachable, trialBoxes });
  const { differences, refusals } = excuseTrials({ differences: [...current, ...carried], manifestCode: drift.expected?.["Worker code"] ?? null, reading: trials, now: now.getTime() });
  const carryLost = previousUnreadable ? unreachable : (previous?.carryLost ?? []).filter((box) => unreachable.includes(box));
  const failing = isFailing({ differences, unreadable: drift.unreadable, carryLost });
  const previousFailing = previous !== null && isFailing(previous);
  return {
    checkedAt,
    firstSeenAt: !failing ? null : (previousFailing && previous.firstSeenAt !== null ? previous.firstSeenAt : checkedAt),
    expected: drift.expected, unreadable: drift.unreadable,
    reachable: probes.length - unreachable.length, total: probes.length, unreachable, differences, freeze, carryLost, skipped: {},
    asked: probes.map((probe) => inventoryName(probe.name)), parked: [], trialBoxes, trialRefusals: refusals,
  };
}

/**
 * The exit codes of `fleet:drift`. 3 is `fleet:status`'s: the code `fleet:converge` and the lab's capture guard already read as "any box differs". "No box
 * answered" is 4, NOT `fleet:status`'s 1: the hourly unit excuses it (the idle-off timer powers workers off, and this read never wakes one), and exit 1 is also
 * what Node returns for a script it cannot load, so a unit that excused 1 would call a missing program a quiet night.
 */
export const DRIFT_EXIT = Object.freeze({ ON_MANIFEST: 0, REFUSED: 2, DIFFERS: 3, NOTHING_ANSWERED: 4 });

/** The drift that has lasted `minAgeMs` at the reading's own time; 0 is all of it. */
export const driftAged = (record: DriftRecord, minAgeMs: number): RecordedDifference[] =>
  notByTrial(record.differences).filter(({ since }) => Date.parse(record.checkedAt) - Date.parse(since) >= minAgeMs);

/** `minAgeMs` is how long a difference must have lasted to fail the check: `OFF_BUILD_OVERDUE_MS` for the hourly unit, and nothing for a person or `fleet:patch`. */
export function driftExitCode(record: DriftRecord, { minAgeMs = 0 }: { minAgeMs?: number } = {}): number {
  // A manifest that cannot be read is a failure however many boxes answered: with every box asleep it must not read as a quiet night.
  if (record.unreadable !== null || driftAged(record, minAgeMs).length > 0 || record.carryLost.length > 0) return DRIFT_EXIT.DIFFERS;
  return record.reachable === 0 ? DRIFT_EXIT.NOTHING_ANSWERED : DRIFT_EXIT.ON_MANIFEST;
}

/** The line that says why the unit passes while it names drift, or none: every difference is younger than the age that fails it. */
export function youngDriftLines(record: DriftRecord, minAgeMs: number): string[] {
  const young = notByTrial(record.differences).length - driftAged(record, minAgeMs).length;
  return young === 0 ? [] : [`${young} difference(s) above began less than ${minAgeMs / 3_600_000} h ago and do not fail this check yet`];
}

/** What the freeze put back today, which boxes it still has to freeze and which it missed, one line each; none when it has not run on this host. */
function freezeLines(freeze: FreezeRun | null): string[] {
  if (freeze === null) return [];
  const at = `at ${freeze.checkedAt}`;
  const each = (byBox: Record<string, string>): string => Object.entries(byBox).map(([box, why]) => `${box} (${why})`).join("; ");
  const line = (what: string, boxes: string): string[] => (boxes === "" ? [] : [`${what}, ${at}: ${boxes}`]);
  return [
    ...line("the freeze put back", Object.entries(freeze.putBack).map(([box, levers]) => `${box} (${levers.join(", ")})`).join("; ")),
    ...line("the freeze did not reach", freeze.unreachable.join(", ")),
    ...line("the freeze did not hold on", freeze.failed.join(", ")),
    ...line("the freeze has not got a lease yet on", each(freeze.leased)),
    ...line("the freeze has no verdict yet on", each(freeze.unfinished)),
    ...line("the freeze MISSED", each(freeze.missed)),
  ];
}

/** The boxes this reading did not get an answer from, and why: held by a lease, silent, or all of them. */
function unreadLines(record: DriftRecord): string[] {
  const lines: string[] = [];
  if (record.parked.length > 0) lines.push(`parked, so not read: ${record.parked.join(", ")}`);
  const skipped = Object.entries(record.skipped).map(([box, why]) => `${box} (${why})`);
  if (skipped.length > 0) lines.push(`not read this time (a lease held the box; its last differences are carried): ${skipped.join(", ")}`);
  const silent = record.unreachable.filter((box) => !(box in record.skipped));
  if (silent.length > 0) lines.push(`not read (unreachable, not a difference): ${silent.join(", ")}`);
  if (record.reachable === 0) {
    lines.push(record.total > 0 && skipped.length === record.total ? "every box was under a lease: nothing was compared" : "no box answered: nothing was compared");
  }
  return lines;
}

export const differenceWords = ({ box, field, has, wants }: Difference): string => `${box} ${field} ${has === null ? "unreported" : `has ${has}`}, the manifest wants ${wants}`;

/** One difference: the drift line, or the trial's own words for one a trial made. A carried one says that it was not read again. */
function differenceLine(difference: RecordedDifference): string {
  const { carried, trial } = difference;
  return `${trial === undefined ? "fleet OFF THE MANIFEST" : `on trial for ${trial}, not drift`} — ${differenceWords(difference)}${carried ? " (last read; it could not be compared again this time)" : ""}`;
}

/** The lines a person reads, one per fact. */
export function driftLines(record: DriftRecord): string[] {
  const lines: string[] = [];
  if (record.unreadable !== null) lines.push(`fleet OFF THE MANIFEST — cannot compare ${record.reachable} reachable box(es): ${record.unreadable}`);
  lines.push(...record.differences.map(differenceLine), ...record.trialRefusals);
  if (record.carryLost.length > 0) {
    lines.push(`fleet CANNOT VOUCH — the previous record could not be read, so what ${record.carryLost.join(", ")} last read as is lost: they did not answer and are not known to be on the manifest`);
  }
  if (record.differences.length === 0 && record.unreadable === null && record.carryLost.length === 0 && record.reachable > 0 && record.expected !== null) {
    lines.push(`fleet on the manifest — ${DRIFT_FIELDS.map((field) => `${field}: ${record.expected?.[field]}`).join("; ")}; all ${record.reachable} boxes that answered`);
  }
  lines.push(...unreadLines(record));
  return [...lines, ...freezeLines(record.freeze)];
}

type Worker = { name: string; url: string; };

type ReadDeps = {
  /** The workers to ask. Absent: `A11Y_WORKERS`, else this host's inventory, else the control plane's over ssh. */
  workers?: () => Worker[];
  probe?: (worker: Worker) => Promise<WorkerProbe>;
  /** What the manifest wants of every box. Absent: `deploy-pins.json` and the pinned worker release. */
  expected?: () => ExpectedFleet | Promise<ExpectedFleet>;
};

type Listed = Worker & { parked?: Parked };

type InventoryDeps = {
  /** This host's inventory file, which need not exist. */
  inventory?: string;
  readFleet?: typeof readControlPlaneFleet;
  warn?: (line: string) => void;
};

/** The boxes this host's own inventory declares; none when it has no inventory. */
function workersHere(inventory: string): Listed[] {
  if (!existsSync(inventory)) return [];
  return inventoryHosts(readFileSync(inventory, "utf8")).map(({ name, host, parked }) => ({ name, url: `http://${host}:${WORKER_PORT}`, ...(parked ? { parked } : {}) }));
}

/** This host's inventory, else the control plane's own; `refusal` says why neither could be read. */
function inventoryOf({ inventory, readFleet }: Required<Pick<InventoryDeps, "inventory" | "readFleet">>): { workers: Listed[]; refusal: string | null } {
  try {
    const here = workersHere(inventory);
    return here.length > 0 ? { workers: here, refusal: null } : readFleet();
  } catch (cause) {
    return { workers: [], refusal: cause instanceof Error ? cause.message : String(cause) };
  }
}

const addressOf = ({ url }: Worker): string => new URL(url).host;

/**
 * The named boxes under their inventory names and parked marks (A11-1255): an address alone has neither, so a parked box would be asked, and a lease would
 * be taken under a name no `maintain` holds. An address the inventory does not list stays as it was named.
 */
function asInventoried(named: Worker[], { inventory = inventoryPathFor(), readFleet = readControlPlaneFleet, warn = (line) => process.stderr.write(`${line}\n`) }: InventoryDeps): Listed[] {
  const { workers, refusal } = inventoryOf({ inventory, readFleet });
  if (refusal !== null) warn(`fleet-drift: the parked marks of the named boxes could not be checked, so each is read: ${refusal}`);
  const declared = new Map(workers.map((worker) => [addressOf(worker), worker]));
  return named.map((worker) => {
    const match = declared.get(addressOf(worker));
    return match ? { ...worker, name: match.name, ...(match.parked ? { parked: match.parked } : {}) } : worker;
  });
}

/** The fleet this host can ask: what a run named, else the inventory on this host (the control plane has one), else the control plane's own over ssh. */
export function workersToRead(deps: InventoryDeps = {}): Listed[] {
  const named = configuredWorkers();
  if (named.length > 0) return asInventoried(named, deps);
  const here = workersHere(deps.inventory ?? inventoryPathFor());
  return here.length > 0 ? here : fleetToProbe({ readFleet: deps.readFleet });
}

async function expectationOf(read: () => ExpectedFleet | Promise<ExpectedFleet>): Promise<Expectation> {
  try {
    return { expected: await read() };
  } catch (cause) {
    return { unreadable: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** Ask every worker and compare it with the manifest. A box that does not answer is a probe with `reachable: false`, never a throw. */
export async function readFleetDrift(deps: ReadDeps = {}): Promise<{ drift: FleetDrift; probes: WorkerProbe[]; }> {
  const workers = (deps.workers ?? workersToRead)();
  const probe = deps.probe ?? probeWorker;
  const probes = await Promise.all(workers.map((worker) => probe(worker)));
  return { drift: driftOf(probes, await expectationOf(deps.expected ?? readExpectedFleet)), probes };
}

/**
 * The boxes among `workers` that differ from the manifest right now, for a job that is about to hand them work. `cannotAsk` when the manifest cannot be
 * read: with no expectation every box would pass, and the caller refuses ("could not ask is not may proceed").
 */
export async function driftingBoxes(workers: Worker[], deps: Omit<ReadDeps, "workers"> = {}): Promise<{ drifting: string[]; } | { cannotAsk: string; }> {
  const { drift } = await readFleetDrift({ ...deps, workers: () => workers });
  if (drift.unreadable !== null) return { cannotAsk: drift.unreadable };
  return { drifting: [...new Set(drift.differences.map(({ box }) => box))] };
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** Written whole and renamed into place, so `fleet-watch`'s ssh `cat` never reads half a record. */
export function writeDriftRecord(path: string, record: DriftRecord): void {
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(partial, path);
}

/** The previous record, and whether one existed that could not be read: a missing file is a first run, a present one that does not parse is a loss. */
export function previousRecordOf(text: string | null): { previous: DriftRecord | null; previousUnreadable: boolean; } {
  const previous = parseDriftRecord(text);
  return { previous, previousUnreadable: text !== null && previous === null };
}

/** The previous record from disk: no file is a first run; a file that cannot be read for any other reason (permissions, a directory) is a loss, as one that does not parse is. */
export function readPreviousRecord(path: string, read: (path: string, encoding: "utf8") => string = readFileSync): ReturnType<typeof previousRecordOf> {
  try {
    return previousRecordOf(read(path, "utf8"));
  } catch (cause) {
    return (cause as NodeJS.ErrnoException)?.code === "ENOENT" ? previousRecordOf(null) : { previous: null, previousUnreadable: true };
  }
}

/** Why this user cannot keep the lease ledger in `dir`, or `null` when it can. It creates nothing. */
export function ledgerDirRefusal(dir: string): string | null {
  try {
    if (!statSync(dir).isDirectory()) return "it is not a directory";
    accessSync(dir, constants.W_OK | constants.X_OK);
    return null;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}

/** Why a `--record` run must ask no box, or `null` when it may go on. */
function recordRefusal(dir: string): string | null {
  const why = ledgerDirRefusal(dir);
  return why === null ? null : `--record refused: the lease ledger cannot be kept in ${dir} (${why}). No box was asked and no record was written. `
    + "The record and the ledger live on the control plane. For a reading here, run `pnpm run fleet:drift` without --record; "
    + "for the record, run a11y-fleet-drift.service on the control plane.";
}

/** A probe for a box that was not asked because a lease held it: unreachable to the record, with the reason in `error`. */
const heldProbe = (worker: Worker, why: string): WorkerProbe => ({ ...worker, reachable: false, error: why });

/**
 * The hourly reading, booked (A11-244). With a `ledger` (`--record`, the unit's form) it takes a SHARED `read` lease on every box no `maintain` lease holds,
 * never queues, and lets it go at the end. A person's `fleet:drift` passes none. A read is safe beside a capture: it sends only `GET /health` and
 * `GET /progress` (`probeWorker`), the same two the job runner and auto-off send mid-capture on every tick, and the worker's `busy` flag exists to answer
 * them. A box under `maintain` (the daily freeze, a shutdown) is not asked this hour: it is recorded as unread, with who held it, and its last differences
 * are carried. A parked box is not asked, leased or counted: it is named in `parked` (A11-835). `unbooked` is why no lease was taken when the ledger could not be read or locked: the boxes are then read anyway.
 */
export async function bookedReading({ workers: declared, ledger, deps = {}, previous, freeze, trials, now }: {
  workers: (Worker & { parked?: Parked })[]; ledger: LeaseLedger | null; deps?: Omit<ReadDeps, "workers">; freeze: FreezeRun | null; trials?: TrialReading; now: Date;
  previous: ReturnType<typeof previousRecordOf>;
}): Promise<{ record: DriftRecord; unbooked: string | null; }> {
  const { usable: workers } = leaveOutParked(declared);
  const parked = declared.filter((worker) => worker.parked).map(({ name }) => inventoryName(name));
  const booking = ledger === null ? null
    : bookReads(ledger, { id: `fleet-drift:${process.pid}`, holder: `fleet-drift:${now.toISOString()}`, label: "a11y-fleet-drift", boxes: workers.map(({ name }) => inventoryName(name)) });
  const skipped = booking?.skipped ?? {};
  try {
    const held = workers.filter(({ name }) => inventoryName(name) in skipped);
    const { drift, probes } = await readFleetDrift({ ...deps, workers: () => workers.filter((worker) => !held.includes(worker)) });
    const unread = held.map((worker) => heldProbe(worker, skipped[inventoryName(worker.name)] ?? ""));
    const record = driftRecordOf({ drift, probes: [...probes, ...unread], ...previous, freeze, trials, now });
    return { record: { ...record, skipped, parked }, unbooked: booking?.unbooked ?? null };
  } finally {
    booking?.release();
  }
}

async function main() {
  const recording = process.argv.includes("--record");
  const refused = recording ? recordRefusal(ledgerDirFromEnv()) : null;
  if (refused !== null) {
    process.stderr.write(`fleet-drift: ${refused}\n`);
    process.exitCode = DRIFT_EXIT.REFUSED;
    return;
  }
  const minAgeMs = recording ? OFF_BUILD_OVERDUE_MS : 0;
  const { record, unbooked } = await bookedReading({ workers: workersToRead(), previous: readPreviousRecord(FLEET_DRIFT_PATH), now: new Date(),
    ledger: recording ? ledgerOnThisHost((line) => process.stderr.write(`fleet-drift: ${line}\n`)) : null, freeze: parseFreezeRun(readOrNull(FREEZE_DAY_PATH)),
    trials: trialReadingHere() });
  if (unbooked !== null) process.stderr.write(`fleet-drift: no read lease was taken (${unbooked}); the boxes were read without one\n`);
  if (recording) writeDriftRecord(FLEET_DRIFT_PATH, record);
  if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
  else for (const line of [...driftLines(record), ...youngDriftLines(record, minAgeMs)]) process.stdout.write(`${line}\n`);
  process.exitCode = driftExitCode(record, { minAgeMs });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
