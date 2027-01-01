/**
 * THE `fleet trial` COMMANDS OVER A STAND-IN FLEET (A11-1092): `remote.ts`'s own commands over a real job store, lease ledger, trials file and waits file in
 * temporary folders, with the clock handed in. Test support only. No box and no control plane.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AsleepRecords } from "../fleet-asleep/asleep.ts";
import { idleFleetOf } from "../fleet-jobs/idle-boxes.ts";
import { remote } from "../fleet-jobs/remote.ts";
import type { RemoteDeps } from "../fleet-jobs/remote.ts";
import { harness } from "../fleet-jobs/runner.fixture.ts";
import { STORE_VERSION } from "../fleet-jobs/types.ts";
import type { BoxRequest, CaptureEntry, JobRequest, JobStateFile } from "../fleet-jobs/types.ts";
import { readTrialsHere } from "../fleet-trials-here.ts";
import type { TrialRecord } from "../fleet-trials.ts";
import type { AskOut, IdleAnswer, WaitAnswer } from "./commands.ts";
import { decide } from "./decide.ts";
import { readInputs } from "./inputs.ts";
import { WaitStore } from "./store.ts";

type AsksAnswer = Omit<WaitAnswer, "asks"> & { asks: AskOut[] };

export const T0 = Date.UTC(2026, 9, 25, 10, 0, 0);
export const MIN = 60_000;
export const HOLDER = "A11-1050";
export const at = (ms: number): string => new Date(ms).toISOString();

export const trialOn = (box: string, owner: string = HOLDER, startedAt: string = at(T0 - 60 * MIN)): TrialRecord =>
  ({ box, owner, release: "p@1.0.0", code: "new", core: "c", startedAt });

export const named = (...names: string[]): BoxRequest => ({ kind: "named", names });

export function rig({ boxes = ["w2", "w3", "w4"], onTrial = boxes }: { boxes?: string[]; onTrial?: string[] } = {}) {
  let now = T0;
  const t = harness({ now: () => now });
  const trialsPath = join(t.dir, "trials.json");
  const waits = new WaitStore(join(t.dir, "waits.json"));
  const setTrials = (records: TrialRecord[]): void => writeFileSync(trialsPath, JSON.stringify(records));
  setTrials(onTrial.map((box) => trialOn(box)));
  const fleet: { drifting: Record<string, string>; parked: string[]; unreachable: string[]; broken: string | null; asleep: AsleepRecords } =
    { drifting: {}, parked: [], unreachable: [], broken: null, asleep: { stamps: {}, proofs: {}, failedWakes: {} } };
  const idleFleet = () => {
    if (fleet.broken !== null) throw new Error(fleet.broken);
    const inventory = boxes.map((name) => ({ name, ...(fleet.parked.includes(name) ? { parked: { since: "2026-10-20", reason: "no answer" } } : {}) }));
    return idleFleetOf(inventory, fleet.drifting, readTrialsHere(trialsPath));
  };
  const sweep = () => {
    const silent = Object.fromEntries(fleet.unreachable.map((name) => [name, { unreachableSince: at(T0), offBuildSince: null, offBuildFields: [] }]));
    return { record: { version: 1 as const, sweptAt: at(now), boxes: silent } };
  };
  const asleep = () => fleet.asleep;
  let asks = 0;
  const deps: RemoteDeps = { store: t.store, ledger: t.ledger, idleFleet, sweep, asleep, waits, trials: () => readTrialsHere(trialsPath), known: () => boxes, now: () => now };
  const run = (...argv: string[]) => remote(argv, deps);
  const answer = <T>(...argv: string[]): T => {
    const result = run(...argv);
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout) as T;
  };
  /** Typed as asks: with no queued job there is no notice among them (`notices.test.ts` is where there is). */
  const wait = (ticket: string, ...want: string[]): AsksAnswer => answer<AsksAnswer>("trial-wait", "--label", ticket, ...(want.length ? want : ["--boxes", "1"]));
  /** The holder, box and waiting tickets of each ask on record. */
  const asked = (): [string, string[]][] => {
    const read = waits.read();
    assert.ok(read.ok);
    return read.record.asks.map((ask) => [ask.box, ask.waiting]);
  };
  const record = () => {
    const read = waits.read();
    assert.ok(read.ok);
    return read.record;
  };
  const idle = (): IdleAnswer => answer<IdleAnswer>("trial-idle");
  const endable = (): string | null => decide(readInputs({ store: t.store, ledger: t.ledger, idleFleet, sweep, asleep }), record(), { now, newId: () => `x${asks++}` }).endable;
  const job = (want: BoxRequest, over: Partial<JobRequest> = {}): string => t.submit(want, { label: HOLDER, submittedAt: at(now), ...over });
  const state = (id: string, captures: Partial<CaptureEntry>[], over: Partial<JobStateFile> = {}): void => t.store.writeState(id, {
    version: STORE_VERSION, state: "running", boxes: [], readings: {}, dropped: [], notes: [], startedAt: at(now),
    captures: captures.map((capture) => ({ page: "p", pass: 1, file: "f", box: "w2", status: "done", ...capture })), ...over });
  return {
    ...t, waits, fleet, deps, run, answer, wait, asked, record, idle, endable, job, state, setTrials, trialsPath, idleFleet, sweep, asleep,
    tick: (ms: number): void => { now += ms; },
    /** `ms` later, with the wait refreshed often enough on the way that it never lapsed. */
    waitThrough: (ms: number, ticket: string, ...want: string[]): AsksAnswer => {
      for (let left = ms; left > 4 * MIN; left -= 4 * MIN) { now += 4 * MIN; wait(ticket, ...want); }
      now += ms % (4 * MIN) || 4 * MIN;
      return wait(ticket, ...want);
    },
    now: () => now,
    told: (ask: AskOut | { id: string }) => answer<{ id: string; toldAt: string }>("trial-told", ask.id),
  };
}
