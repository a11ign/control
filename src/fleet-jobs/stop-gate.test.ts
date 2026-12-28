/** May the running service be stopped now (A11-1068). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeJobs, stopRefusal } from "./stop-gate.ts";
import { JobStore } from "./store.ts";
import { HEARTBEAT_STALE_MS } from "./view.ts";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const id = (n: number): string => `fj-20261228T100000Z-00000${n}`;

function withStore(files: Record<string, string>, body: (store: JobStore) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "fleet-idle-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    body(new JobStore(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const beat = (over: Record<string, unknown> = {}): string => JSON.stringify({ heartbeatAt: new Date(NOW).toISOString(), ...over });

test("queued, running and unreadable jobs are active; ended ones of any version, and a submit that has not landed, are not", () => withStore({
  [`${id(1)}/request.json`]: "{}",
  [`${id(2)}/state.json`]: JSON.stringify({ version: 1, state: "running" }),
  [`${id(3)}/state.json`]: "not json",
  [`${id(4)}/state.json`]: JSON.stringify({ version: 99, state: "done" }),
  [`${id(5)}/results/x.json`]: "{}",
}, (store) => assert.deepEqual(activeJobs(store), [id(1), id(2), id(3)])));

test("only a live service that does not say it drains, with a job to lose, may not be stopped", () => {
  const job = { [`${id(1)}/request.json`]: "{}" };
  withStore({ ...job, "service.json": beat() }, (store) => {
    assert.match(stopRefusal(store, NOW) ?? "", new RegExp(id(1)));
    assert.equal(stopRefusal(store, NOW + HEARTBEAT_STALE_MS), null, "a stale heartbeat is no running service");
  });
  withStore({ ...job, "service.json": beat({ drains: true }) }, (store) => assert.equal(stopRefusal(store, NOW), null));
  withStore({ "service.json": beat() }, (store) => assert.equal(stopRefusal(store, NOW), null));
  withStore(job, (store) => assert.equal(stopRefusal(store, NOW), null, "no heartbeat, no service"));
});
