/**
 * A KNOWN FLEET for the figures' tests (A11-1061): a real `LeaseLedger` and `JobStore` and real record files in a temporary folder, with the private things
 * (page addresses, speech, error messages, box addresses, ticket keys) in every place that could leak into a figure or a line.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobStore, writeJsonAtomic } from "../fleet-jobs/store.ts";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import type { CaptureEntry, JobRequest, JobStateFile } from "../fleet-jobs/types.ts";
import type { ReadOptions } from "./read.ts";

export const PRIVATE = ["https://secret.example/page", "Heading level one Secret", "boom at C:\\private", "192.0.2.77", "A11-9999"] as const;
export const MINUTE = 60_000;

export const jobId = (n: number): string => `fj-20261227T12000${n}Z-00000${n}`;

type Capture = Partial<CaptureEntry> & { box: string; status: CaptureEntry["status"] };

export function fleet(now = Date.now()) {
  const dir = mkdtempSync(join(tmpdir(), "fleet-figures-"));
  const storeDir = join(dir, "store");
  const checkout = join(dir, "control");
  mkdirSync(storeDir);
  mkdirSync(join(checkout, "runs"), { recursive: true });
  const store = new JobStore(storeDir);
  const ledgerPath = join(dir, "ledger.json");
  const ledger = new LeaseLedger(ledgerPath, { now: () => now });
  const iso = (ago: number): string => new Date(now - ago).toISOString();

  const job = (n: number, { captures, request = {}, state = {} }: { captures?: Capture[]; request?: Partial<JobRequest>; state?: Partial<JobStateFile> }): string => {
    const id = jobId(n);
    store.writeRequest({ version: 1, id, label: PRIVATE[4], pages: [PRIVATE[0]], boxes: { kind: "ready" }, passes: 1, body: {}, freeze: null,
      submittedBy: PRIVATE[4], submittedAt: iso(60 * MINUTE), ...request });
    if (captures) {
      store.writeState(id, { version: 1, state: "running", boxes: [], readings: {}, dropped: [], notes: [PRIVATE[2]], startedAt: iso(50 * MINUTE), ...state,
        captures: captures.map((capture, i) => ({ page: PRIVATE[0], pass: 1, file: `${i}.json`, ...capture })) });
    }
    return id;
  };
  const record = (id: string, file: string, capture: unknown): void => store.writeRecord(id, file, { capturedAt: iso(0), worker: "a", status: 500, capture });
  const json = (path: string, value: unknown): void => writeJsonAtomic(path, value);
  const runs = (name: string, value: unknown): void => json(join(checkout, "runs", name), value);
  const sinceRecord = join(dir, "since.json");

  json(sinceRecord, { version: 1, sweptAt: iso(30 * MINUTE), boxes: {} });
  runs("fleet-auto-off-state.json", { shutdownRequestedAt: {} });
  runs("fleet-box-watch.json", { version: 1, at: now, boxes: {} });
  writeFileSync(store.servicePath(), JSON.stringify({ pid: 1, commit: "x", startedAt: iso(MINUTE), heartbeatAt: iso(1000) }));

  const copyStates = { control: join(dir, "control-follow.json"), jobs: join(dir, "jobs-follow.json") };
  const followed = { head: "x", target: "x", behindSince: null, failure: null, unfinishedPlayFrom: null, checkedAt: iso(MINUTE) };
  json(copyStates.control, { copy: "control", ...followed });
  json(copyStates.jobs, { copy: "fleet-jobs", ...followed });

  const options = (over: Partial<ReadOptions> = {}): ReadOptions => ({
    storeDir, ledgerPath, now, since: now - 60 * MINUTE, inventory: () => [], checkout, sinceRecord, plays: () => [], copyStates, trialIdle: () => ({ boxes: [], waiting: 0, idleMinutesWhileJobWaits: 0 }), ...over,
  });
  return { dir, now, iso, store, ledger, job, record, runs, sinceRecord, copyStates, json, options };
}
