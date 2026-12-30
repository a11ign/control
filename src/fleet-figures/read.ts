/**
 * READS THE CONTROL PLANE'S OWN RECORDS (A11-1061) for `remote.ts figures` and `errors`. Read-only, and no box is asked anything: this and every module
 * of this folder that runs on the control plane import no worker client and no wake module (a test walks their imports).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { controlStatePath, readCheckedState } from "../checkout-follow/state.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { JobStore } from "../fleet-jobs/store.ts";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import { parseStamps } from "../fleet-asleep/asleep.ts";
import { AUTO_OFF_STATE_FILE } from "../fleet-asleep/records.ts";
import { readAsleepHere } from "../fleet-asleep/here.ts";
import { FREEZE_DAY_PATH, parseFreezeDay } from "../fleet-leases/freeze-day.ts";
import type { SinceRecord } from "../fleet-since.ts";
import type { ServiceBeat } from "../fleet-jobs/view.ts";
import { BOX_WATCH_PATH, parseBoxWatch } from "./box-watch.ts";
import { SOURCES } from "./inputs.ts";
import type { Inputs, Job, PlayFailure, Source } from "./inputs.ts";

/** Literals held equal to their owners' by a test: importing those modules would bring a box client or an ssh route with them. */
export const SINCE_RECORD = "/var/lib/a11y-fleet-sweep/since.json";
/** The plays that change what a box runs. A play's unit is `a11y-fleet-<playbook>.service`, and a deploy of named boxes is `a11y-fleet-deploy-<id>.service` (A11-1094). */
const UPDATE_UNIT = /^a11y-fleet-(deploy(-.+)?|patch|provision-role)\.service$/;
/**
 * The program every play's unit starts, by which the journal finds its lines. Never `-u` with a pattern: `journalctl` then goes through every unit name the journal holds, which took 20 s of the control
 * machine's one core each minute, where this takes under one.
 */
const PLAY_PROGRAM = "SYSLOG_IDENTIFIER=ansible-playbook";

const RECAP = /^(\S+)\s*:\s+ok=\d+\s+changed=\d+\s+unreachable=(\d+)\s+failed=(\d+)/;
const DAY_MS = 24 * 3_600_000;
/** The power-off ticks every 10 s and can be held up by a shutdown it dispatched; a watch older than this is not being kept. */
export const WATCH_STALE_MS = 15 * 60_000;

export type Run = (file: string, args: string[]) => { status: number | null; stdout: string; stderr: string };
const runProcess: Run = (file, args) => {
  const done = spawnSync(file, args, { encoding: "utf8", timeout: 15_000, maxBuffer: 16 * 1024 * 1024 });
  return { status: done.status, stdout: done.stdout ?? "", stderr: done.error?.message ?? done.stderr ?? "" };
};

/** The recap lines since `since` that count a failure, from the journal of the update plays' units. Null when the journal could not be read. */
export function readPlayFailures(since: number, run: Run = runProcess): PlayFailure[] | null {
  const done = run("journalctl", ["--no-pager", "-o", "json", "--since", `@${Math.floor(since / 1000)}`, "--grep", "unreachable=[0-9]+ +failed=[0-9]+", PLAY_PROGRAM]);
  // `journalctl --grep` exits 1 for no match, and says nothing.
  if (done.status !== 0 && !(done.status === 1 && !done.stdout.trim() && !done.stderr.trim())) return null;
  try {
    return done.stdout.split("\n").filter(Boolean).flatMap((text) => {
      const line = JSON.parse(text) as { MESSAGE?: unknown; _SYSTEMD_UNIT?: unknown; __REALTIME_TIMESTAMP?: unknown };
      if (!UPDATE_UNIT.test(String(line._SYSTEMD_UNIT))) return [];
      const recap = RECAP.exec(typeof line.MESSAGE === "string" ? line.MESSAGE : "");
      if (!recap || (recap[2] === "0" && recap[3] === "0")) return [];
      return [{ unit: String(line._SYSTEMD_UNIT), box: recap[1]!, at: Math.floor(Number(line.__REALTIME_TIMESTAMP) / 1000) }];
    });
  } catch { return null; }
}

const attempt = <T>(read: () => T | null): T | null => { try { return read(); } catch { return null; } };
const fileOf = <T>(path: string, parse: (text: string) => T | null): T | null => attempt(() => parse(readFileSync(path, "utf8")));

function parseSince(text: string): SinceRecord | null {
  const record = JSON.parse(text) as Partial<SinceRecord> | null;
  return record?.version === 1 && typeof record.sweptAt === "string" && typeof record.boxes === "object" && record.boxes !== null ? (record as SinceRecord) : null;
}

/** When the job's state was last written, or null for a job that has none yet. */
const writtenAt = (path: string): number | null => attempt(() => statSync(path).mtimeMs);

/**
 * The jobs that can matter: every queued and running one, and those written since `floor`. A store holds thousands, and one that ended long ago is not
 * read. A job whose files cannot be read is left out: the service fails it with the reason.
 */
function readJobs(store: JobStore, floor: number): Job[] | null {
  if (!existsSync(store.dir)) return null;
  return store.list().flatMap((id) => {
    const written = writtenAt(join(store.jobDir(id), "state.json"));
    if (written !== null && written < floor) return [];
    const request = store.readRequest(id);
    const state = store.readState(id);
    if (!request?.ok || (state && !state.ok)) return [];
    return [{ id, request: request.value, state: state?.ok ? state.value : null, cancelled: store.isCancelled(id) }];
  });
}

export type ReadOptions = {
  storeDir: string;
  ledgerPath: string;
  now: number;
  /** The oldest error asked for. */
  since: number;
  /** The inventory's boxes; throws when it cannot be read. */
  inventory: () => { name: string; parked?: unknown }[];
  checkout?: string;
  sinceRecord?: string;
  plays?: (since: number) => PlayFailure[] | null;
  /** The updaters' state files of the two copies on the control machine. */
  copyStates?: { control: string; jobs: string };
  /** The trial boxes and waits (`trialFigures`), handed in by `remote.ts`: this module imports nothing of what decides them. */
  trialIdle: () => Inputs["trials"];
};

export function readInputs({ storeDir, ledgerPath, now, since, inventory, checkout = CONTROL_PLANE_CHECKOUT_PATH, sinceRecord = SINCE_RECORD, plays = readPlayFailures,
  copyStates = { control: controlStatePath("control"), jobs: controlStatePath("fleet-jobs") }, trialIdle }: ReadOptions): Inputs {
  const store = new JobStore(storeDir);
  // The ledger is read before the power-off's state: the power-off stamps a box before it lets the lease go, so a reader that finds no lease finds the stamp.
  const ledger = attempt(() => new LeaseLedger(ledgerPath, { now: () => now }).live());
  const read = {
    inventory: attempt(() => inventory().map((box) => ({ name: box.name, parked: Boolean(box.parked) }))),
    ledger: ledger?.ok ? ledger.ledger : null,
    jobs: attempt(() => readJobs(store, Math.min(since, now - DAY_MS))),
    sweep: fileOf(sinceRecord, parseSince),
    freeze: fileOf(join(checkout, FREEZE_DAY_PATH), parseFreezeDay),
    plays: attempt(() => plays(since)),
    watch: fileOf(join(checkout, BOX_WATCH_PATH), (text) => {
      const watch = parseBoxWatch(text);
      return watch && now - watch.at <= WATCH_STALE_MS ? watch : null;
    }),
    offBoxes: fileOf(join(checkout, AUTO_OFF_STATE_FILE), (text) => { const stamps = parseStamps(text); return stamps && Object.keys(stamps); }),
    beat: fileOf(store.servicePath(), (text) => { const beat = JSON.parse(text) as Partial<ServiceBeat>; return typeof beat.heartbeatAt === "string" ? (beat as ServiceBeat) : null; }),
  };
  const copies = { control: readCheckedState(copyStates.control), jobs: readCheckedState(copyStates.jobs) };
  const keyOf: Record<Exclude<Source, "copies" | "trial_waits">, keyof typeof read> = { inventory: "inventory", ledger: "ledger", jobs: "jobs", sweep: "sweep", freeze: "freeze", plays: "plays", box_watch: "watch", power: "offBoxes", service: "beat" };
  const trials = attempt(trialIdle);
  const asleep = readAsleepHere(checkout);
  const asleepRecords = read.offBoxes === null || "unreadable" in asleep ? null : asleep;
  const readable = (source: Source): boolean => {
    if (source === "copies") return copies.control !== null && copies.jobs !== null;
    // The power-off's record is read only when both of its files are.
    if (source === "power") return asleepRecords !== null;
    return source === "trial_waits" ? trials !== null : read[keyOf[source]] !== null;
  };
  const sources = Object.fromEntries(SOURCES.map((source) => [source, readable(source)])) as Record<Source, boolean>;
  return { now, ...read, asleepRecords, copies, trials, record: (job, file) => store.readRecord(job, file), sources };
}
