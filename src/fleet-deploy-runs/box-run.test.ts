/** A11-1094: what a run of named boxes is told on the command line, and how it waits. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bookedBoxes, givenAndStartedLine, parseWaitFlag, runUnit, unitStartedAt } from "./box-run.ts";
import { boxRunFlags, unleasedTrialTargets } from "../fleet-playbook.ts";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import { ledgerPathIn } from "../fleet-leases/paths.ts";
import { ownNvdaExtraVars, ownNvdaRun, type OwnNvdaRun } from "./own-nvda.ts";
import { WAIT_SLICE_MS, waitForDeploy, waitOverSsh } from "../fleet-leases/deploy-lease.ts";
import { isDeployUnit } from "../fleet-play-unit.ts";

test("A11-1094: only deploy.yml and own-nvda.yml with named boxes book them; every other run is a fleet run", () => {
  assert.deepEqual(bookedBoxes("deploy.yml", "w3,w4"), ["w3", "w4"]);
  assert.deepEqual(bookedBoxes("own-nvda.yml", "w3"), ["w3"]);
  for (const [chosen, limit] of [["deploy.yml", undefined], ["deploy.yml", "a11y_workers"], ["provision-role.yml", "w3"], ["recover.yml", "w3"]] as const) {
    assert.equal(bookedBoxes(chosen, limit), null, `${chosen} ${limit}`);
  }
  assert.equal(isDeployUnit(runUnit()), true);
  assert.notEqual(runUnit(1, 2), runUnit(1, 3), "two commands at one moment have two units");
});

test("A11-1094: --wait takes whole minutes from 1 to 240, written with = or a space", () => {
  assert.deepEqual(parseWaitFlag(["--limit=w3"]), { minutes: null });
  assert.deepEqual(parseWaitFlag(["--wait=1"]), { minutes: 1 });
  assert.deepEqual(parseWaitFlag(["--wait", "240"]), { minutes: 240 });
  for (const argv of [["--wait"], ["--wait=0"], ["--wait=241"], ["--wait=1.5"], ["--wait", "soon"]]) assert.ok("refusal" in parseWaitFlag(argv), argv.join(" "));
});

test("A11-1094: the flags a play does not take are refused", () => {
  const refused = (chosen: string, limitFlag: string | undefined, ...argv: string[]) => {
    const got = boxRunFlags({ chosen, limitFlag, argv });
    return "refusal" in got ? got.refusal : "";
  };
  assert.match(refused("provision-role.yml", undefined, "--wait=5"), /only deploy\.yml waits/);
  assert.match(refused("deploy.yml", undefined, "--lease=x"), /without a deploy of named boxes/);
  assert.match(refused("deploy.yml", "w3", "--lease=a b"), /a lease id/);
  assert.match(refused("deploy.yml", "w3", "--off"), /only own-nvda\.yml/);
  assert.match(refused("own-nvda.yml", undefined, "--owner=A11-1"), /without --limit/);
  assert.match(refused("own-nvda.yml", "a11y_workers", "--owner=A11-1"), /never takes the whole fleet/);
  assert.match(refused("own-nvda.yml", "w3"), /--owner/);
  assert.equal(refused("own-nvda.yml", "w3", "--owner=A11-1"), "");
  assert.equal(refused("deploy.yml", "w3", "--lease=fleet-deploy:A11-1:x", "--wait=5"), "");
});

test("A11-1094: another pin than the repository's is checked whole and handed to the play; a value a shell would read is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "own-nvda-pin-"));
  try {
    const pin = { repository: "a11ign/nvda", runId: "1", artifact: "x", archive: "nvda.zip", archiveSha256: "a".repeat(64), fileList: "files.txt", fileListSha256: "b".repeat(64) };
    const at = (value: object) => { writeFileSync(join(dir, "pin.json"), JSON.stringify(value)); return ownNvdaRun({ owner: "A11-1", off: false, pinPath: join(dir, "pin.json") }); };
    const named = at(pin) as OwnNvdaRun;
    assert.equal(ownNvdaExtraVars(named), ` -e own_nvda_state=present -e '${JSON.stringify({ own_nvda_pin: pin })}'`);
    assert.ok("refusal" in at({ ...pin, archive: "a'; reboot" }));
    assert.ok("refusal" in at({ ...pin, runId: undefined }));
    const pinned = ownNvdaRun({ owner: "A11-1", off: true, pinPath: undefined }) as OwnNvdaRun;
    assert.equal(ownNvdaExtraVars(pinned), " -e own_nvda_state=pinned");
    assert.ok("refusal" in ownNvdaRun({ owner: "A11-1", off: true, pinPath: join(dir, "pin.json") }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A11-1094: a wait whose connection drops is asked again under the same place in the queue, and left once the deadline has passed", async () => {
  const wait = { id: "fleet-deploy:A11-1:x", owner: "A11-1", boxes: ["w3"], ttlMs: 1000, enqueuedAt: 5, deadline: 10_000 };
  const asked: string[] = [];
  let clock = 0;
  const clockwork = { now: () => clock, sleep: async () => { clock += 4000; } };
  const remote = (answers: number) => (command: string) => {
    asked.push(command);
    if (command.includes(" release ")) return "";
    if (asked.length <= answers) throw Object.assign(new Error("Connection closed"), { status: 255 });
    return JSON.stringify({ taken: true, takenAt: 7 });
  };
  assert.deepEqual(await waitOverSsh(wait, remote(2), clockwork), { ok: true, takenAt: 7 });
  assert.equal(new Set(asked).size, 1, "one command, with the same id and the same time of joining");
  asked.length = 0;
  clock = 0;
  const gone = await waitOverSsh(wait, remote(99), clockwork);
  assert.equal(gone.ok, false);
  assert.match(asked.at(-1)!, / release fleet-deploy:A11-1:x$/);
});

test("A11-1094: the line the after-merge check reads says both times and the seconds between, from the unit's own start", () => {
  assert.equal(givenAndStartedLine(0, 42_000), "  box given 1970-01-01T00:00:00.000Z, deploy started 1970-01-01T00:00:42.000Z (42 s)\n");
  assert.equal(unitStartedAt("u", () => "@42\n", 1), 42_000);
  assert.equal(unitStartedAt("u", () => "n/a", 1), 1);
  assert.equal(unitStartedAt("u", () => { throw new Error("ssh"); }, 1), 1);
});

test("A11-1094: each ask of a wait is short, so a command that is gone leaves no waiter; the deadline is still the whole wait", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wait-slice-"));
  try {
    const ledger = new LeaseLedger(ledgerPathIn(dir));
    ledger.tryTake({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "A11-930", boxes: ["w3"] });
    let clock = Date.now();
    const clockwork = { now: () => clock, sleep: async (ms: number) => { clock += ms; } };
    const wait = { id: "fleet-deploy:x", owner: "A11-1", boxes: ["w3"], ttlMs: 1000, enqueuedAt: clock, deadline: clock + 3_600_000 };
    const started = clock;
    assert.equal((await waitForDeploy(ledger, wait, { ...clockwork, until: clock + WAIT_SLICE_MS })).taken, false);
    assert.ok(clock - started <= WAIT_SLICE_MS + 2000, String(clock - started));
    ledger.releaseAll("j");
    const behind = ledger.tryTake({ id: "k", holder: "fleet-jobs:k", kind: "capture", label: "A11-931", boxes: ["w3"], respectQueue: true });
    assert.equal(behind.taken, false, "the place in the queue is kept");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A11-1094: a trial over every ready box leaves out one that carries another ticket's own NVDA, and says whose", () => {
  const probes = ["w2", "w3"].map((name) => ({ name, state: "ready" }));
  const targets = unleasedTrialTargets({ limitFlag: undefined, probes, leasedNow: () => ({}), ownNvdaNow: () => ({ w3: "A11-9" }) });
  assert.deepEqual(targets, { boxes: ["w2"], warning: null, leftOut: [{ name: "w3", state: "carries our NVDA for A11-9" }] });
});

test("A11-1094: the freeze and the sweep also wait for a deploy of named boxes", () => {
  for (const unit of ["a11y-fleet-freeze-daily.service", "a11y-fleet-sweep.service"]) {
    const text = readFileSync(new URL(`../../ansible/files/${unit}`, import.meta.url), "utf8");
    assert.match(text, /a11y-fleet-deploy\.service "a11y-fleet-deploy-\*\.service"/, unit);
  }
});

test("A11-1094: a wait takes the boxes once they are released; at its deadline it gives up its place in the queue", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wait-take-"));
  try {
    const ledger = new LeaseLedger(ledgerPathIn(dir));
    ledger.tryTake({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "A11-930", boxes: ["w3"] });
    let clock = Date.now();
    let release = true;
    const clockwork = { now: () => clock, sleep: async (ms: number) => { clock += ms; if (release) ledger.releaseAll("j"); } };
    const wait = { id: "fleet-deploy:x", owner: "A11-1", boxes: ["w3"], ttlMs: 60_000, enqueuedAt: clock, deadline: clock + 60_000 };
    assert.equal((await waitForDeploy(ledger, wait, clockwork)).taken, true);
    ledger.releaseAll(wait.id);
    release = false;
    ledger.tryTake({ id: "j", holder: "fleet-jobs:j", kind: "capture", label: "A11-930", boxes: ["w3"] });
    const late = { ...wait, id: "fleet-deploy:y", deadline: clock + 4000 };
    assert.equal((await waitForDeploy(ledger, late, clockwork)).taken, false);
    assert.ok(clock >= late.deadline);
    ledger.releaseAll("j");
    assert.equal(ledger.tryTake({ id: "k", holder: "fleet-jobs:k", kind: "capture", label: "A11-931", boxes: ["w3"], respectQueue: true }).taken, true, "nobody is left in the queue");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A11-1094: --off names no build, so another pin with it is refused", () => {
  assert.match(JSON.stringify(ownNvdaRun({ owner: "A11-1", off: true, pinPath: "/nonexistent" })), /with --off/);
});
