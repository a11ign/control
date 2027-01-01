/**
 * A BOX OUR OWN IDLE POWER-OFF SWITCHED OFF IS ASLEEP (A11-1108). Each test writes the power-off's state and the wake-proof ledger into a temporary checkout
 * and runs the real readers on them, then each surface: `fleet:status`, the write gate, `fleet status` and the box state Grafana gets.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fleetStatus, LINK, renderHead } from "../fleet-status.ts";
import type { LinkAnswer } from "../fleet-status.ts";
import { linkGate, linkGateFor } from "../fleet-playbook.ts";
import { advanceWakeProof, wakeFleet } from "../fleet-wake.ts";
import { sweep } from "../fleet-sweep.ts";
import { errorsFrom } from "../fleet-figures/errors.ts";
import { sinceReportLines } from "../fleet-since.ts";
import { boxStatusOf, readLive } from "../fleet-box-status/remote.ts";
import { statusCommand, tableOf } from "../fleet-box-status/command.ts";
import { copiesOnMain } from "../checkout-follow/copies.fixture.ts";
import { readInputs } from "../fleet-figures/read.ts";
import { figuresFrom, IDLE_WHILE_WAITING } from "../fleet-figures/figures.ts";
import { fleet } from "../fleet-figures/fleet.fixture.ts";
import { AUTO_OFF_STATE_FILE, SINCE_RECORD, WAKE_PROOF_FILE } from "./records.ts";
import { parseProofs, parseStamps } from "./asleep.ts";
import type { Times } from "./asleep.ts";
import { readAsleepHere } from "./here.ts";
import { readAsleepLive } from "./read.ts";

const STAMP = Date.UTC(2026, 11, 28, 23, 48, 10);
const PROVEN = Date.UTC(2026, 11, 28, 23, 20, 57);
const BOX = "a11y-worker-12";
const OTHER = "a11y-worker-15";
const LINE = `${BOX} asleep (switched off by us at 2026-12-28T23:48Z; a job that names it wakes it)`;
const BLAME = /cable|power|chairman/i;

type Records = { stamps?: Times; proofs?: Times; stateText?: string; failedWakes?: Times; sinceText?: string };

/** A checkout holding the two files; one left out of `records` is not there at all. */
function checkoutWith({ stamps, proofs, stateText, failedWakes, sinceText }: Records): string {
  const dir = mkdtempSync(join(tmpdir(), "fleet-asleep-"));
  mkdirSync(join(dir, "runs"));
  if (stamps) writeFileSync(join(dir, AUTO_OFF_STATE_FILE), JSON.stringify({ idleSince: {}, shutdownRequestedAt: stamps, fetchedAt: null, refusal: null }, null, 2));
  if (stateText !== undefined) writeFileSync(join(dir, AUTO_OFF_STATE_FILE), stateText);
  if (proofs) writeFileSync(join(dir, WAKE_PROOF_FILE), `${JSON.stringify({ provenAt: proofs }, null, 2)}\n`);
  if (failedWakes) writeFileSync(sinceFileIn(dir), sweepRecordText(failedWakes));
  if (sinceText !== undefined) writeFileSync(sinceFileIn(dir), sinceText);
  return dir;
}
/** The sweep's record lives outside a checkout; here it is put in the temporary one, so no test reads this host's own. */
const sinceFileIn = (checkout: string): string => join(checkout, "since.json");
const sweepRecordText = (failedWakes: Times): string => JSON.stringify({ version: 1, sweptAt: new Date(STAMP).toISOString(), boxes: Object.fromEntries(
  Object.entries(failedWakes).map(([box, at]) => [box, { unreachableSince: new Date(at).toISOString(), offBuildSince: null, offBuildFields: [], wakeFailedAt: new Date(at).toISOString() }])) });
const hereOn = (checkout: string) => readAsleepHere(checkout, sinceFileIn(checkout));
const OURS: Records = { stamps: { [BOX]: STAMP }, proofs: { [BOX]: PROVEN } };

/** What `sh` on the control plane answers: the real command of `readAsleepLive`, run here. */
const sh = (command: string): string => execFileSync("sh", ["-c", command], { encoding: "utf8" });
const liveOn = (checkout: string) => () => readAsleepLive({ transport: sh, checkout, sinceRecord: sinceFileIn(checkout) });

const workerOf = (name: string, parked = false) => ({ name: `${name}  192.0.2.${name.split("-")[2]}`, url: `http://192.0.2.${name.split("-")[2]}:8765`,
  ...(parked ? { parked: { since: "2026-12-20", reason: "cable" } } : {}) });
const silent = async ({ name, url }: { name: string; url: string }) => ({ name, url, reachable: false, error: "connect EHOSTUNREACH" });
const offEverywhere = (rows: { name: string }[]): Map<string, LinkAnswer> => new Map(rows.map(({ name }) => [name, { verdict: LINK.OFF, detail: "FAILED" }]));

async function statusOver(checkout: string, workers = [workerOf(BOX)]) {
  const asked: string[] = [];
  const status = await fleetStatus({ workers: () => workers, probe: silent, asleepRead: liveOn(checkout), macRead: () => new Map(),
    linkRead: (rows) => { asked.push(...rows.map(({ name }) => name.split(/\s+/)[0]!)); return offEverywhere(rows); },
    switchRead: () => ({ lines: [], states: [], table: null, ifIndexIsPort: null }), sinceRead: () => ({ missing: true }), trialsRead: () => ({ records: [] }) });
  return { status, asked, shown: [...renderHead(status), ...sinceReportLines(status.since, new Date(STAMP))].join("\n") };
}

async function withCheckout<T>(records: Records, run: (checkout: string) => T | Promise<T>): Promise<T> {
  const checkout = checkoutWith(records);
  try { return await run(checkout); } finally { rmSync(checkout, { recursive: true, force: true }); }
}

test("Wanted 1, fleet:status: the line above the table, the row and --json say asleep, with the time", () => withCheckout(OURS, async (checkout) => {
  const { status, asked, shown } = await statusOver(checkout);
  assert.equal(status.linkLayer.lines[0], LINE);
  assert.deepEqual(asked, [], "layer 2 is not asked about an asleep box");
  const json = JSON.parse(JSON.stringify(status));
  assert.deepEqual([json.rows[0].state, json.rows[0].asleepSince], ["asleep", "2026-12-28T23:48:10.000Z"]);
  assert.deepEqual(json.linkLayer.gate, { hold: false, off: [], unknown: [], asleep: [BOX] });
  const row = renderHead(status).at(-1)!;
  assert.match(row, /asleep .*switched off by us at 2026-12-28T23:48Z/);
  assert.doesNotMatch(shown, /EHOSTUNREACH/);
  assert.deepEqual([status.reachable, status.total], [0, 1]);
}));

test("Wanted 2, fleet:status: an asleep box holds no write and nobody is sent to a cable, its power or the chairman", () => withCheckout(OURS, async (checkout) => {
  const { status, shown } = await statusOver(checkout);
  assert.equal(status.linkLayer.gate?.hold, false);
  assert.equal(status.linkLayer.lines.at(-1), `fleet write: may proceed — the silent boxes are asleep; asleep: ${BOX}`);
  assert.doesNotMatch(shown, BLAME);
}));

test("Wanted 2: beside a box that is off, the HOLD names only that one", () => withCheckout(OURS, async (checkout) => {
  const { status, asked } = await statusOver(checkout, [workerOf(BOX), workerOf(OTHER)]);
  assert.deepEqual(asked, [OTHER]);
  assert.equal(status.linkLayer.lines.at(-1), `fleet write: HOLD — off the network: ${OTHER}; unknown: none; asleep: ${BOX}`);
}));

test("beside a box that is on the network with no worker, the proceed line does not call the asleep one on the network", () => withCheckout(OURS, async (checkout) => {
  const status = await fleetStatus({ workers: () => [workerOf(BOX), workerOf(OTHER)], probe: silent, asleepRead: liveOn(checkout), macRead: () => new Map(),
    linkRead: (rows) => new Map(rows.map(({ name }) => [name, { verdict: LINK.ON, detail: "REACHABLE" }])),
    switchRead: () => ({ lines: [], states: [], table: null, ifIndexIsPort: null }), sinceRead: () => ({ missing: true }), trialsRead: () => ({ records: [] }) });
  assert.equal(status.linkLayer.lines.at(-1),
    `fleet write: may proceed — every other box that did not answer is ON THE NETWORK, so it is the worker, not the wire; asleep: ${BOX}`);
}));

/** The words of before this ticket, for a silent box that is off at layer 2. */
async function assertTodaysWords(checkout: string, parked = false) {
  const { status, shown } = await statusOver(checkout, [workerOf(BOX, parked)]);
  assert.equal(status.rows[0]!.state, "unreachable");
  assert.equal(status.rows[0]!.asleepSince, undefined);
  assert.equal(status.linkLayer.lines[0], `OFF THE NETWORK (no layer-2 answer from ${BOX}: check cable and power)`);
  assert.equal(status.linkLayer.lines.at(-1), `fleet write: HOLD — off the network: ${BOX}; unknown: none`);
  // A11-1175: a parked box is not woken, and nobody is sent to it.
  assert.equal(/only the chairman|fleet:wake/.test(shown), !parked, shown);
  assert.match(shown, /EHOSTUNREACH/);
  assert.equal("asleep" in status.linkLayer.gate!, false);
}

test("Wanted 3: a box that did not answer a wake since keeps today's words", () => {
  const proofs = advanceWakeProof([{ name: BOX, state: "no-answer" }], { [BOX]: PROVEN }, STAMP + 60_000);
  assert.deepEqual(proofs, {}, "positive control: a failed wake drops the proof");
  return withCheckout({ stamps: { [BOX]: STAMP }, proofs }, (checkout) => assertTodaysWords(checkout));
});

test("Wanted 3: a box that went silent without our power-off keeps today's words", () =>
  withCheckout({ stamps: {}, proofs: { [BOX]: PROVEN } }, (checkout) => assertTodaysWords(checkout)));

test("Wanted 3: a box woken after our power-off keeps today's words; a proof at the stamp's own time is not after it", async () => {
  await withCheckout({ stamps: { [BOX]: STAMP }, proofs: { [BOX]: STAMP + 1 } }, (checkout) => assertTodaysWords(checkout));
  await withCheckout({ stamps: { [BOX]: STAMP }, proofs: { [BOX]: STAMP } }, async (checkout) => assert.equal((await statusOver(checkout)).status.rows[0]!.state, "asleep"));
});

test("a proof that lapsed while the box slept is not a failed wake", () =>
  withCheckout({ stamps: { [BOX]: STAMP }, proofs: { [BOX]: STAMP - 30 * 24 * 3_600_000 } }, async (checkout) => {
    assert.equal((await statusOver(checkout)).status.rows[0]!.state, "asleep");
  }));

test("Wanted 3: records that cannot be read call no box asleep, keep today's words and say why", async () => {
  await withCheckout({ stateText: "half a fi", proofs: { [BOX]: PROVEN } }, async (checkout) => {
    const { status } = await statusOver(checkout);
    assert.equal(status.rows[0]!.state, "unreachable");
    assert.deepEqual(status.linkLayer.lines.slice(0, 2), [`asleep boxes unread: ${AUTO_OFF_STATE_FILE} is not the power-off's state`,
      `OFF THE NETWORK (no layer-2 answer from ${BOX}: check cable and power)`]);
    assert.deepEqual(status.linkLayer.gate, { hold: true, off: [BOX], unknown: [] });
  });
});

test("Wanted 4: a parked box with a stamp and a proof is never asleep, and holds with no advice to wake it", () =>
  withCheckout(OURS, async (checkout) => {
    await assertTodaysWords(checkout, true);
    const { status } = await statusOver(checkout, [workerOf(BOX, true)]);
    assert.equal(status.parked[0]!.answering, false);
  }));

test("a fleet where every box answers is not asked for the records", async () => {
  let reads = 0;
  const status = await fleetStatus({ workers: () => [workerOf(BOX)], probe: async (w) => ({ ...w, reachable: true, health: { ready: true } }),
    asleepRead: () => { reads += 1; return { unreadable: "no" }; }, switchRead: () => ({ lines: [], states: [], table: null, ifIndexIsPort: null }),
    sinceRead: () => ({ missing: true }), trialsRead: () => ({ records: [] }) });
  assert.deepEqual([reads, status.asleepUnread, status.linkLayer.gate], [0, null, null]);
});

test("without asleepRead, as the sweep and the drift watch call it, a stamped box is unreachable", () => withCheckout(OURS, async () => {
  const status = await fleetStatus({ workers: () => [workerOf(BOX)], probe: silent, linkRead: offEverywhere, macRead: () => new Map(),
    switchRead: () => ({ lines: [], states: [], table: null, ifIndexIsPort: null }), sinceRead: () => ({ missing: true }), trialsRead: () => ({ records: [] }) });
  assert.equal(status.rows[0]!.state, "unreachable");
}));

test("both readers: a missing file is an empty record, and a read that fails is unreadable without the ssh argv", async () => {
  await withCheckout({}, (checkout) => {
    for (const read of [() => hereOn(checkout), liveOn(checkout)]) assert.deepEqual(read(), { stamps: {}, proofs: {}, failedWakes: {} });
  });
  await withCheckout(OURS, (checkout) => {
    for (const read of [() => hereOn(checkout), liveOn(checkout)]) assert.deepEqual(read(), { stamps: OURS.stamps, proofs: OURS.proofs, failedWakes: {} });
    writeFileSync(join(checkout, WAKE_PROOF_FILE), "");
    for (const read of [() => hereOn(checkout), liveOn(checkout)]) assert.deepEqual(read(), { unreadable: `${WAKE_PROOF_FILE} is not a wake-proof ledger` });
    rmSync(join(checkout, WAKE_PROOF_FILE));
    mkdirSync(join(checkout, WAKE_PROOF_FILE));
    assert.match((hereOn(checkout) as { unreadable: string }).unreadable, /EISDIR/);
    assert.match((liveOn(checkout)() as { unreadable: string }).unreadable, /could not be read/);
  });
  const failed = (error: object) => (readAsleepLive({ transport: () => { throw Object.assign(new Error("ssh -i /secret/key"), error); } }) as { unreadable: string }).unreadable;
  assert.equal(failed({ stderr: "first\nssh: timed out\n", status: 255 }), "the control plane's records could not be read: ssh: timed out");
  assert.equal(failed({ stderr: "", status: 7 }), "the control plane's records could not be read: the read exited 7");
  assert.equal(failed({ status: null }), "the control plane's records could not be read: the read did not run");
  assert.deepEqual(readAsleepLive({ transport: () => "{}" }), { unreadable: "the control plane's answer was cut short" });
  assert.match((readAsleepLive({ checkout: "/root/c; reboot" }) as { unreadable: string }).unreadable, /not a plain absolute path/);
});

/** `fleet status`: the remote half run in a checkout, then the client's print of its answer. */
async function boxStatus(checkout: string, parked = false) {
  const sweptAt = new Date().toISOString();
  const sincePath = sinceFileIn(checkout);
  const swept = existsSync(sincePath) ? (JSON.parse(readFileSync(sincePath, "utf8")) as { boxes: object }).boxes : {};
  writeFileSync(sincePath, JSON.stringify({ version: 1, sweptAt, boxes: swept }));
  const reading = await readLive({ sincePath, trialsPath: join(checkout, "none"), workers: () => [workerOf(BOX, parked)], probe: silent, asleepRead: () => hereOn(checkout) });
  const answer = boxStatusOf(reading, new Date(), { freeze: null, drift: null }, copiesOnMain(new Date()));
  assert.equal(answer.code, 0, answer.stderr);
  const printed = (args: string[]) => {
    let out = "";
    statusCommand(args, { call: () => ({ reached: true, code: 0, stdout: answer.stdout, stderr: "" }), out: (t) => { out += t; }, err: () => {}, installedCli: () => null });
    return out;
  };
  return { table: printed([]), json: JSON.parse(printed(["--json"])) };
}

test("Wanted 1 and 2, fleet status: the same line, --json carries the box, and it is no box alert", () => withCheckout(OURS, async (checkout) => {
  const { table, json } = await boxStatus(checkout);
  assert.ok(table.split("\n").includes(LINE), table);
  assert.deepEqual(json.asleep, [{ box: BOX, since: "2026-12-28T23:48:10.000Z" }]);
  assert.deepEqual(json.boxAlerts, []);
  assert.doesNotMatch(table, BLAME);
}));

test("Wanted 4, fleet status: a parked box is not asleep", () => withCheckout(OURS, async (checkout) => {
  const { table, json } = await boxStatus(checkout, true);
  assert.deepEqual(json.asleep, []);
  assert.doesNotMatch(table, /asleep/);
}));

test("fleet status says the records are unread, and prints an answer from a control plane a build behind", async () => {
  await withCheckout({ stateText: "{}" }, async (checkout) => {
    const { table } = await boxStatus(checkout);
    assert.match(table, /^asleep boxes unread: .*is not the power-off's state$/m);
  });
  const behind = { readAt: "2026-12-29T00:00:00.000Z", sweptAt: "2026-12-29T00:00:00.000Z", boxAlerts: [], parked: [], trials: [], trialsUnread: null, copies: [] };
  assert.deepEqual(tableOf(behind), ["no box is over its threshold", "swept 2026-12-29T00:00:00.000Z"]);
});

/** The box states Grafana gets, over a real ledger, job store and watch. The power-off stamped `off` and `gone`, and the sweep found `gone` silent. */
function boxStates({ proofs, parked = false, proofText }: { proofs?: Times; parked?: boolean; proofText?: string }) {
  const f = fleet();
  try {
    f.job(2, {}); // waiting
    f.runs("fleet-auto-off-state.json", { shutdownRequestedAt: { off: f.now - 60_000, gone: f.now - 60_000 } });
    if (proofs) f.runs("fleet-wake-proof.json", { provenAt: proofs });
    if (proofText !== undefined) writeFileSync(join(f.dir, "control", WAKE_PROOF_FILE), proofText);
    f.json(f.sinceRecord, { version: 1, sweptAt: f.iso(1000), boxes: { gone: { unreachableSince: f.iso(2000) } } });
    const inventory = () => ["off", "gone", "idle"].map((name) => ({ name, parked: parked && name === "off" ? { reason: "x" } : undefined }));
    const samples = figuresFrom(readInputs(f.options({ inventory })));
    return {
      states: Object.fromEntries(samples.filter((s) => s.name === "a11y_fleet_box_state" && s.value === 1).map((s) => [s.labels.box, s.labels.state])),
      idleWhileWaiting: samples.find((s) => s.name === IDLE_WHILE_WAITING)?.value,
      power: samples.find((s) => s.name === "a11y_fleet_source_read" && s.labels.source === "power")?.value,
    };
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}
const bothProven = () => ({ off: 1, gone: 1 });

test("Wanted 1, Grafana: the box state is asleep whatever the sweep saw, and it still counts as free while a job waits", () => {
  assert.deepEqual(boxStates({ proofs: bothProven() }), { states: { off: "asleep", gone: "asleep", idle: "idle" }, idleWhileWaiting: 3, power: 1 });
});

test("A11-1118, Grafana: the sweep's finding stands for a box whose wake failed, which has no proof left", () => {
  assert.deepEqual(boxStates({ proofs: { off: 1 } }), { states: { off: "asleep", gone: "unreachable", idle: "idle" }, idleWhileWaiting: 2, power: 1 });
});

test("Wanted 3 and 4, Grafana: a failed wake is not asleep, nor is a parked box", () => {
  assert.equal(boxStates({ proofs: {} }).states.off, "idle");
  assert.equal(boxStates({}).states.off, "idle", "no ledger at all is an empty one");
  assert.equal(boxStates({ proofs: bothProven(), parked: true }).states.off, "off_on_purpose");
});

test("Grafana: with the proofs unreadable a stamped box gets no state, the others keep theirs, and the source is unread", () => {
  assert.deepEqual(boxStates({ proofText: "not json" }), { states: { gone: "unreachable", idle: "idle" }, idleWhileWaiting: 1, power: 0 });
});

const HOLD_FREE = { hold: false, off: [], unknown: [], asleep: [BOX, OTHER] };
const wake = (...names: string[]) => `asleep: ${names.join(", ")}. Wake them first: pnpm run fleet:wake -- ${names.join(" ")}`;

test("the write gate refuses a run that would reach an asleep box, with the wake command and no blame", () => {
  for (const chosen of ["deploy.yml", "provision-role.yml", "patch.yml"]) {
    for (const limitFlag of [undefined, "a11y_workers"]) {
      const { refusal } = linkGate({ chosen, gate: HOLD_FREE, allowOffline: [], limitFlag });
      assert.equal(refusal, `REFUSING ${chosen}: ${wake(BOX, OTHER)}`);
      assert.doesNotMatch(refusal!, BLAME);
    }
  }
  assert.equal(linkGate({ chosen: "deploy.yml", gate: HOLD_FREE, allowOffline: [], limitFlag: OTHER }).refusal, `REFUSING deploy.yml: ${wake(OTHER)}`);
});

test("the write gate lets through a run that reaches no asleep box, or one that names each with --allow-offline", () => {
  const clear = { refusal: null, notice: null };
  assert.deepEqual(linkGate({ chosen: "deploy.yml", gate: HOLD_FREE, allowOffline: [], limitFlag: "a11y-worker-2" }), clear);
  assert.deepEqual(linkGate({ chosen: "deploy.yml", gate: HOLD_FREE, allowOffline: [BOX, OTHER] }), clear);
  assert.equal(linkGate({ chosen: "deploy.yml", gate: HOLD_FREE, allowOffline: [BOX] }).refusal, `REFUSING deploy.yml: ${wake(OTHER)}`);
});

test("the write gate says both refusals when a box is off and the run also reaches an asleep one", () => {
  const gate = { hold: true, off: ["a11y-worker-3"], unknown: [], asleep: [BOX] };
  const both = linkGate({ chosen: "deploy.yml", gate, allowOffline: [] }).refusal!;
  assert.match(both, /off the network: {2}a11y-worker-3\n/);
  assert.ok(both.endsWith(`\nREFUSING deploy.yml: ${wake(BOX)}`), both);
  const named = linkGate({ chosen: "deploy.yml", gate, allowOffline: ["a11y-worker-3"] });
  assert.deepEqual(named, { refusal: `REFUSING deploy.yml: ${wake(BOX)}`, notice: null });
});

const ANSIBLE_CFG = "[defaults]\ninventory = /etc/a11ign/inventory.yml\n";
const GROUP_VARS = "a11y_worker_port: 8765\n";
const INVENTORY = `all:\n  children:\n    a11y_workers:\n      hosts:\n        ${BOX}:\n          ansible_host: 192.0.2.12\n`;

test("the gate a write play runs reads the records and carries the run's --limit", () => withCheckout(OURS, async (checkout) => {
  const gateWith = (limitFlag: string | undefined) => linkGateFor({ chosen: "deploy.yml", argv: [], ansibleCfgText: ANSIBLE_CFG, groupVarsText: GROUP_VARS, limitFlag,
    readInventories: (paths) => [{ path: paths[0]!, text: INVENTORY }], asleepRead: liveOn(checkout),
    status: (deps) => fleetStatus({ ...deps, probe: silent, linkRead: offEverywhere, macRead: () => new Map(),
      switchRead: () => ({ lines: [], states: [], table: null, ifIndexIsPort: null }), sinceRead: () => ({ missing: true }), trialsRead: () => ({ records: [] }) }) });
  assert.equal((await gateWith(undefined)).refusal, `REFUSING deploy.yml: ${wake(BOX)}`);
  const elsewhere = await gateWith("a11y-worker-2");
  assert.equal(elsewhere.refusal, null);
  assert.ok(elsewhere.lines.includes(LINE));
}));

/** `ansible/wake.yml` itself, from a copy of the play in a temporary checkout, at an address nothing answers on. */
function runWakePlay(checkout: string): { status: number | null; output: string } {
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  mkdirSync(join(checkout, "ansible"));
  copyFileSync(join(repo, "ansible/wake.yml"), join(checkout, "ansible/wake.yml"));
  symlinkSync(join(repo, "src"), join(checkout, "src"));
  writeFileSync(join(checkout, "hosts.yml"), `a11y_workers:\n  hosts:\n    ${BOX}:\n      ansible_host: 127.0.0.1\n      mac: "02:00:00:00:00:01"\n`);
  const done = spawnSync("ansible-playbook", ["-i", "hosts.yml", "ansible/wake.yml", "-e", JSON.stringify({ a11y_port: 1, a11y_wol_broadcast: "127.0.0.1", a11y_wake_retries: 1, a11y_wake_delay: 0 })],
    { cwd: checkout, encoding: "utf8", timeout: 120_000, env: { ...process.env, ANSIBLE_CONFIG: "", ANSIBLE_HOME: join(checkout, ".ansible"), ANSIBLE_REMOTE_TEMP: join(checkout, ".ansible/tmp") } });
  return { status: done.status, output: `${done.stdout}${done.stderr}` };
}

const hasAnsible = spawnSync("ansible-playbook", ["--version"]).status === 0;

test("Wanted 3: a box a hand-run wake.yml did not wake loses its proof, and the others keep theirs",
  { skip: hasAnsible ? false : "ansible-playbook is needed to run the play here. Not run, and not counted as a pass." },
  () => withCheckout({ stamps: { [BOX]: STAMP }, proofs: { [BOX]: PROVEN, [OTHER]: PROVEN } }, (checkout) => {
    const { status, output } = runWakePlay(checkout);
    assert.notEqual(status, 0, output);
    assert.match(output, /did not serve \/health after the magic packet/);
    assert.deepEqual(hereOn(checkout), { stamps: { [BOX]: STAMP }, proofs: { [OTHER]: PROVEN }, failedWakes: {} }, output);
  }));

test("the script the play runs leaves the ledger as `advanceWakeProof` would, and leaves what is not a ledger alone", () =>
  withCheckout({ proofs: { [BOX]: PROVEN, [OTHER]: PROVEN } }, (checkout) => {
    const ledger = join(checkout, WAKE_PROOF_FILE);
    const run = (...args: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL("./wake-failed.ts", import.meta.url)), ...args], { encoding: "utf8" });
    assert.equal(run(ledger, BOX).status, 0);
    assert.deepEqual(JSON.parse(readFileSync(ledger, "utf8")), { provenAt: advanceWakeProof([{ name: BOX, state: "no-answer" }], { [BOX]: PROVEN, [OTHER]: PROVEN }, STAMP) });
    writeFileSync(ledger, "half a fi");
    assert.equal(run(ledger, BOX).status, 1);
    assert.equal(readFileSync(ledger, "utf8"), "half a fi");
    rmSync(ledger);
    assert.equal(run(ledger, BOX).status, 0);
    assert.throws(() => readFileSync(ledger), /ENOENT/, "no ledger is not made");
    assert.equal(run(ledger).status, 2);
  }));

/** An `ssh` on PATH that runs the read of the two records against `checkout`, and fails every other command. */
function fakeSsh(checkout: string): string {
  const bin = join(checkout, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ssh"), `#!/bin/sh
for last; do :; done
case "$last" in *a11y-asleep-next*) ;; *) exit 1 ;; esac
sh -c "$(printf '%s' "$last" | sed -e 's#/root/control/#${checkout}/#g' -e 's#${SINCE_RECORD}#${sinceFileIn(checkout)}#g')"
`);
  chmodSync(join(bin, "ssh"), 0o755);
  return bin;
}

test("`pnpm run fleet:status`, as a process, reads the records over the control plane's ssh", () => withCheckout(OURS, (checkout) => {
  const env = { ...process.env, PATH: `${fakeSsh(checkout)}:${process.env.PATH}`, A11Y_WORKERS: "http://127.0.0.1:1", A11Y_CONTROL_HOST: "192.0.2.1", A11Y_PVE_KEY: "/nowhere",
    A11Y_FLEET_URL: "http://127.0.0.1:1" };
  writeFileSync(join(checkout, AUTO_OFF_STATE_FILE), JSON.stringify({ shutdownRequestedAt: { "127.0.0.1:1": STAMP } }));
  writeFileSync(join(checkout, WAKE_PROOF_FILE), JSON.stringify({ provenAt: { "127.0.0.1:1": PROVEN } }));
  const done = spawnSync(process.execPath, [fileURLToPath(new URL("../fleet-status.ts", import.meta.url)), "--json"], { env, encoding: "utf8", timeout: 60_000 });
  assert.equal(JSON.parse(done.stdout).rows[0].state, "asleep", done.stderr);
}));

test("a record that holds `null` or a list where the times should be is not one", () => {
  for (const held of ["null", "[1]", "7"]) {
    assert.equal(parseStamps(`{"shutdownRequestedAt":${held}}`), null, held);
    assert.equal(parseProofs(`{"provenAt":${held}}`), null, held);
  }
});

test("--allow-offline when no box was silent is refused by name, not thrown", () => {
  assert.match(linkGate({ chosen: "deploy.yml", gate: null, allowOffline: [BOX] }).refusal!, /refusing --allow-offline=a11y-worker-12: no box is held/);
});

// ---- A11-1218: the sweep saw its wake fail, and the ledger still holds the old proof ----

const FAILED_AFTER: Records = { ...OURS, failedWakes: { [BOX]: STAMP + 60_000 } };

test("A11-1218: a failed wake after the stamp is not asleep in fleet:status, the write gate and fleet status, though the proof survived", () =>
  withCheckout(FAILED_AFTER, async (checkout) => {
    await assertTodaysWords(checkout);
    const { json } = await boxStatus(checkout);
    assert.deepEqual(json.asleep, []);
  }));

test("A11-1218: a wake that failed at the stamp's own time counts; one before it is over, and the box reads asleep", async () => {
  const stateWith = (at: number) => withCheckout({ ...OURS, failedWakes: { [BOX]: at } }, async (checkout) => (await statusOver(checkout)).status.rows[0]!.state);
  assert.equal(await stateWith(STAMP), "unreachable");
  assert.equal(await stateWith(STAMP - 1), "asleep");
});

test("A11-1218, both readers: the sweep's record gives the failed wakes; text that is not the record calls no box asleep", async () => {
  await withCheckout(FAILED_AFTER, (checkout) => {
    for (const read of [() => hereOn(checkout), liveOn(checkout)]) {
      assert.deepEqual(read(), { stamps: OURS.stamps, proofs: OURS.proofs, failedWakes: { [BOX]: STAMP + 60_000 } });
    }
  });
  for (const sinceText of ["half a fi", "null", JSON.stringify({ version: 2, boxes: {} }), JSON.stringify({ version: 1 }), JSON.stringify({ version: 1, boxes: [] }),
    JSON.stringify({ version: 1, boxes: null })]) {
    await withCheckout({ ...OURS, sinceText }, (checkout) => {
      for (const read of [() => hereOn(checkout), liveOn(checkout)]) assert.deepEqual(read(), { unreadable: `${SINCE_RECORD} is not the sweep's record` }, sinceText);
    });
  }
  await withCheckout({ ...OURS, sinceText: JSON.stringify({ version: 1, boxes: { [BOX]: null, [OTHER]: { wakeFailedAt: "x" }, n: { wakeFailedAt: 7 } } }) }, (checkout) => {
    assert.deepEqual((hereOn(checkout) as { failedWakes: Times }).failedWakes, {});
  });
  assert.deepEqual(readAsleepLive({ transport: () => "{}\na11y-asleep-next\n{}" }), { unreadable: "the control plane's answer was cut short" });
  assert.match((readAsleepLive({ sinceRecord: "/tmp/x; reboot" }) as { unreadable: string }).unreadable, /not a plain absolute path: \/tmp\/x; reboot/);
});

test("A11-1218, fleet status on the control plane: the asleep rule reads the same sweep record as the rest of the answer", () => withCheckout({ sinceText: "half a fi" }, async (checkout) => {
  const reading = await readLive({ sincePath: sinceFileIn(checkout), trialsPath: join(checkout, "none"), workers: () => [workerOf(BOX)], probe: silent });
  assert.equal(reading.asleepUnread, `${SINCE_RECORD} is not the sweep's record`);
}));

test("A11-1218, the whole chain: a wake that cannot write the ledger, through the sweep's record, to the box-unreachable line", async () => {
  const f = fleet();
  try {
    const stamp = f.now - 60_000;
    f.runs("fleet-auto-off-state.json", { shutdownRequestedAt: { [BOX]: stamp } });
    f.runs("fleet-wake-proof.json", { provenAt: { [BOX]: stamp - 60_000 } });
    const inputs = () => readInputs(f.options({ inventory: () => [{ name: BOX }] }));
    let clock = f.now;
    const silentReading = { rows: [{ name: `${BOX}  192.0.2.12`, state: "unreachable" }], drift: { unreadable: null, differences: [] } };
    const code = await sweep({
      status: async () => silentReading, jobs: () => ({ endedAt: [] }), readPrevious: () => ({ missing: true }), now: () => new Date(f.now), log: () => {},
      targets: () => [{ name: BOX, host: "192.0.2.12", mac: "02:00:00:00:00:01" }], write: (record) => f.json(f.sinceRecord, record),
      wake: (targets) => wakeFleet(targets, { send: async () => 3, macRead: () => new Map(), now: () => clock, sleep: async (ms) => { clock += ms; },
        request: async () => { throw new Error("no answer"); }, proofTransport: () => { throw new Error("No space left on device"); } }),
    });
    assert.equal(code, 0);
    assert.deepEqual(errorsFrom(inputs(), 0).filter((line) => line.kind === "box-unreachable").map((line) => line.id), [`sweep:${BOX}:${f.now}`]);
    assert.deepEqual(figuresFrom(inputs()).filter((s) => s.name === "a11y_fleet_box_state" && s.value === 1).map((s) => s.labels.state), ["unreachable"]);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});
