/** `remote.ts`'s TRIAL VERBS AND FIGURES AS THE CONTROL MACHINE RUNS THEM (A11-1092): the real entry point as a process, over a temp folder. A stand-in `ssh` answers for the inventory. No box. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import { ledgerPathIn } from "../fleet-leases/paths.ts";
import { JobStore } from "../fleet-jobs/store.ts";
import { sourcesHere } from "./inputs.ts";

const REMOTE = new URL("../fleet-jobs/remote.ts", import.meta.url).pathname;
const INVENTORY = ["==> /etc/a11ign/inventory.yml", "all:", "  children:", "    a11y_workers:", "      hosts:", "        w2:", "          ansible_host: 192.0.2.2", ""].join("\n");

test("the program: a ticket waits, is answered about the idle box, the box is booked and put back, and the figures say each step", () => {
  const dir = mkdtempSync(join(tmpdir(), "trial-entry-"));
  try {
    mkdirSync(join(dir, "jobs"));
    const file = (name: string, text: string): string => { writeFileSync(join(dir, name), text); return join(dir, name); };
    file("inventory", INVENTORY);
    chmodSync(file("ssh", `#!/bin/sh\ncat '${join(dir, "inventory")}'\n`), 0o755);
    const journal = file("journal-args", "");
    chmodSync(file("journalctl", `#!/bin/sh\necho "$@" >> '${journal}'\n`), 0o755);
    writeFileSync(new JobStore(join(dir, "jobs")).servicePath(), JSON.stringify({ heartbeatAt: new Date().toISOString() }));
    const trials = file("trials.json", JSON.stringify([{ box: "w2", owner: "A11-1", release: "nvda-worker@1.0.0", code: "c", core: "c", startedAt: "2026-10-25T09:00:00Z" }]));
    const waits = join(dir, "waits.json");
    const env = { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, A11Y_CONTROL_HOST: "192.0.2.1", A11Y_PVE_KEY: join(dir, "no-key"),
      A11Y_FLEET_JOBS_DIR: join(dir, "jobs"), A11Y_FLEET_LEASES_DIR: join(dir, "leases"), A11Y_FLEET_DRIFT_FILE: file("drift.json", JSON.stringify({ differences: [] })),
      A11Y_FLEET_TRIALS_FILE: trials, A11Y_FLEET_SINCE_FILE: file("since.json", JSON.stringify({ version: 1, sweptAt: new Date().toISOString(), boxes: {} })), A11Y_FLEET_WAITS_FILE: waits,
      A11Y_FLEET_ASLEEP_CHECKOUT: dir };
    const run = (...argv: string[]): string => {
      const reply = spawnSync(process.execPath, [REMOTE, ...argv], { encoding: "utf8", env });
      assert.equal(reply.status, 0, reply.stderr);
      return reply.stdout;
    };

    const said = run("trial-wait", "--label", "A11-2", "--boxes", "1");
    const [ask] = (JSON.parse(said) as { asks: { id: string }[] }).asks;
    assert.ok(ask, said);
    run("trial-told", ask!.id);
    const stored = JSON.parse(readFileSync(waits, "utf8")) as { asks: { toldAt: number }[] };
    stored.asks[0]!.toldAt -= 11 * 60_000;
    writeFileSync(waits, JSON.stringify(stored));
    const sample = (): ((name: string, labels?: Record<string, string>) => number | undefined) => {
      const { samples } = JSON.parse(run("figures")) as { samples: { name: string; labels: Record<string, string>; value: number }[] };
      return (name, labels = {}) => samples.find((each) => each.name === name && JSON.stringify(each.labels) === JSON.stringify(labels))?.value;
    };
    assert.equal(sample()("a11y_fleet_tickets_waiting_for_box"), 1);

    assert.deepEqual(JSON.parse(run("trial-end-next")), { end: { box: "w2", holder: "A11-1", ask: ask!.id }, unread: null });
    const ledger = new LeaseLedger(ledgerPathIn(join(dir, "leases"))).live();
    assert.ok(ledger.ok);
    assert.deepEqual(ledger.ledger.leases.map((lease) => [lease.boxes, lease.label]), [[["w2"], "A11-1"]]);
    const figures = sample();
    assert.ok(figures("a11y_fleet_trial_box_idle_seconds", { box: "w2" })! >= 0);
    assert.equal(figures("a11y_fleet_box_state", { box: "w2", state: "held" }), 1, "the figures read this ledger");
    assert.equal(figures("a11y_fleet_service_up"), 1, "the figures are read as of now");
    for (const source of ["inventory", "ledger", "jobs", "trial_waits"]) assert.equal(figures("a11y_fleet_source_read", { source }), 1, source);
    run("errors", "--since", "2026-10-25T00:00:00Z");
    for (const call of readFileSync(journal, "utf8").trim().split("\n")) assert.match(call, /--since @\d+ /, "every read of the plays' journal has a time to start from");

    writeFileSync(trials, "[]");
    run("trial-end-done", "w2", "ok");
    assert.equal((JSON.parse(run("trial-idle")) as { history: unknown[] }).history.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A11-1218: the power-off's records are read with the sweep record the environment names, not this host's own", () => {
  const dir = mkdtempSync(join(tmpdir(), "trial-sources-"));
  try {
    const since = join(dir, "since.json");
    const failedAt = "2026-12-29T08:21:22.000Z";
    writeFileSync(since, JSON.stringify({ version: 1, sweptAt: failedAt, boxes: { w2: { unreachableSince: failedAt, offBuildSince: null, offBuildFields: [], wakeFailedAt: failedAt } } }));
    const asleep = sourcesHere({ A11Y_FLEET_ASLEEP_CHECKOUT: dir, A11Y_FLEET_SINCE_FILE: since }).asleep();
    assert.deepEqual(asleep, { stamps: {}, proofs: {}, failedWakes: { w2: Date.parse(failedAt) } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
