// no-token: gh -- `runBehindTheGates` runs with `ssh`, the claim and `exit` injected; nothing reaches the fleet-hold read, which is the only `gh` call.
/**
 * A STOPPED DEPLOY GIVES ITS LEASE BACK (A11-1163). Each run here is a real process that is sent a real signal, against a control machine in a directory.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { holdRun } from "./hold.ts";
import type { GatedRun } from "../fleet-playbook.ts";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { controlMachine, type ControlMachine } from "./control.fixture.ts";
import { releaseAfterPlayCommand, STOP_STATUS, type StopSignal } from "./stop.ts";

const RUN = fileURLToPath(new URL("./stop-run.fixture.ts", import.meta.url));
const OWN_NVDA = fileURLToPath(new URL("./own-nvda-stop.fixture.ts", import.meta.url));
const SIGNALS = Object.keys(STOP_STATUS) as StopSignal[];

async function until(truth: () => boolean, what: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!truth()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function start(args: string[]) {
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { out += chunk; });
  const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
  return { child, closed, out: () => out };
}

async function onControl(body: (control: ControlMachine) => Promise<void>): Promise<void> {
  const control = controlMachine();
  try { await body(control); } finally { control.dispose(); }
}

const leased = (control: ControlMachine): boolean => Object.keys(control.held()).length > 0;

for (const signal of SIGNALS) {
  test(`${signal} while the deploy waits for the claim: the lease is gone when it exits`, () => onControl(async (control) => {
    await control.run({ holder: "fleet", chosen: "patch.yml" });
    const run = start([RUN, control.root, "waiting"]);
    await until(() => run.out().includes("at:waiting"), "the wait");
    assert.equal(leased(control), true);
    run.child.kill(signal);
    assert.equal(await run.closed, STOP_STATUS[signal], run.out());
    assert.equal(leased(control), false, run.out());
  }));

  test(`${signal} during the wake: the lease and the claim are gone when it exits, and nothing was started`, () => onControl(async (control) => {
    const run = start([RUN, control.root, "waking"]);
    await until(() => run.out().includes("at:waking"), "the wake");
    assert.equal(leased(control), true);
    run.child.kill(signal);
    assert.equal(await run.closed, STOP_STATUS[signal], run.out());
    assert.equal(leased(control), false, run.out());
    assert.deepEqual(Object.keys(control.units()), []);
    assert.equal(control.claims().every((claim) => claim.endedAt !== undefined), true, JSON.stringify(control.claims()));
  }));

  test(`a second ${signal} while the first is undoing changes nothing`, () => onControl(async (control) => {
    const run = start([RUN, control.root, "waking"]);
    await until(() => run.out().includes("at:waking"), "the wake");
    run.child.kill(signal);
    await until(() => run.out().includes(`stopped by ${signal}`), "the handler");
    run.child.kill(signal);
    assert.equal(await run.closed, STOP_STATUS[signal], run.out());
    assert.equal(leased(control), false, run.out());
  }));

  test(`${signal} after the play has started: the play is left, and the lease is held until it ends`, () => onControl(async (control) => {
    const run = start([RUN, control.root, "playing"]);
    await until(() => run.out().includes("at:playing"), "the follow");
    const [unit] = Object.keys(control.units());
    run.child.kill(signal);
    assert.equal(await run.closed, STOP_STATUS[signal], run.out());
    assert.match(run.out(), /the play goes on: a11y-fleet-deploy-\S+/);
    assert.match(run.out(), /record the put-back: .*--limit=a11y-worker-7/);
    // Past a poll of the unit that releases it.
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    assert.equal(control.units()[unit!]!.sub, "running");
    assert.equal(leased(control), true, "released while the play runs");
    control.endPlay(unit!.replace(/\.service$/, ""));
    await until(() => !leased(control), "the release after the play", 20_000);
  }));

  test(`fleet:own-nvda, ${signal}: the play is passed the signal, no other starts, and the lease is released`, () => onControl(async (control) => {
    const standIn = join(control.root, "play.mjs");
    const log = join(control.root, "plays.log");
    writeFileSync(standIn, `
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args.includes("--preflight")) process.exit(0);
const log = (line) => appendFileSync(${JSON.stringify(log)}, line + "\\n");
for (const [signal, status] of [["SIGTERM", 143], ["SIGINT", 130]]) process.on(signal, () => { log("got " + signal); process.exit(status); });
log("play " + args.join(" "));
setInterval(() => {}, 1000);
`);
    const run = start([OWN_NVDA, control.root, standIn, "--put-back", "--owner=A11-932", "--limit=a11y-worker-7", "--allow-protocol-change"]);
    const logged = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
    await until(() => logged().length > 0, "the play");
    assert.equal(leased(control), true);
    run.child.kill(signal);
    assert.equal(await run.closed, STOP_STATUS[signal], run.out());
    assert.deepEqual(logged().slice(1), [`got ${signal}`], run.out());
    await until(() => !leased(control), "the release", 20_000);
  }));
}

test("the release handed to the control plane carries nothing systemd would expand, and names a unit no start check counts as a play", () => {
  const command = releaseAfterPlayCommand({ id: "fleet-deploy:put-back:x1-2", chosenUnit: "a11y-fleet-deploy", boxes: ["a11y-worker-7"], ttlMs: 60_000 });
  assert.match(command, /^systemd-run --collect --unit=a11y-lease-release-fleet-deploy-put-back-x1-2 \/bin\/sh -c 'echo [A-Za-z0-9+/=]+ \| base64 -d \| sh'$/);
});

/** A stand-in `ssh` that says which process group it and its caller are in. */
test("the ssh and the wake that a Ctrl-C must not cut short run in their own process group", () => {
  const dir = mkdtempSync(join(tmpdir(), "own-group-"));
  try {
    writeFileSync(join(dir, "ssh"), "#!/bin/sh\necho $$ $(ps -o pgid= -p $$) $(ps -o pgid= -p $PPID)\n", { mode: 0o755 });
    const script = `
import { sshToControlPlane } from ${JSON.stringify(new URL("../control-plane-fleet.ts", import.meta.url).href)};
import { runThere } from ${JSON.stringify(new URL("./wake-named.ts", import.meta.url).href)};
process.stdout.write(sshToControlPlane("x", { capture: true, ownGroup: true }));
await runThere("x", () => ({ file: "ssh", args: [] }));
`;
    const ran = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, A11Y_CONTROL_HOST: "192.0.2.1", A11Y_PVE_KEY: "/nonexistent" } });
    assert.equal(ran.status, 0, ran.stderr);
    const lines = ran.stdout.trim().split("\n").map((line) => line.split(/\s+/));
    assert.equal(lines.length, 2, ran.stdout);
    for (const [pid, group, callers] of lines) assert.deepEqual([group === pid, group === callers], [true, false], ran.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** What a signal would undo for this run: the commands sent to the control plane, and the fleet claims ended. */
async function undone(run: Partial<GatedRun>) {
  const sent: string[] = [];
  const ended: number[] = [];
  let undo = () => {};
  await holdRun({ chosen: "deploy.yml", followBudgetMs: 60_000, ...run } as GatedRun, {
    now: Date.now, sleep: async () => {}, claim: () => ({ refusal: null, notice: null }), endLock: (_chosen, _remote, graceMs) => { ended.push(graceMs!); },
    remote: (command) => { sent.push(command); return '{"ok":true,"takenAt":1}'; },
    onStop: (next) => { undo = next; },
  });
  sent.length = 0;
  undo();
  return { released: sent.filter((command) => command.includes(" release ")).length, ended };
}

test("a stopped run releases the lease it took itself, and never the caller's own", async () => {
  assert.deepEqual(await undone({ limitFlag: "a11y-worker-7" }), { released: 1, ended: [] });
  assert.deepEqual(await undone({ limitFlag: "a11y-worker-7", lease: "mine" }), { released: 0, ended: [] });
});

test("a stopped fleet run that was waiting ends its claim, and one that was not waiting has none to end", async () => {
  assert.deepEqual(await undone({ waitMinutes: 5 }), { released: 0, ended: [0] });
  assert.deepEqual(await undone({}), { released: 0, ended: [] });
});
