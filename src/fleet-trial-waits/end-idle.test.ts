/** THE PROGRAM THAT PUTS A BOX BACK (A11-1092), with a stand-in for the control machine and for the deploy. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { linkGate } from "../fleet-playbook.ts";
import { playUnitName, startedMessage } from "../fleet-play-unit.ts";
import { DEPLOY_LIMIT_MS, endIdle, endLease, heldBoxes, mayStillRun, outcomeOf, pnpmHere, reasonOf } from "./end-idle.ts";
import { endHolder } from "./decide.ts";
import type { Ran } from "./end-idle.ts";

const STARTED = startedMessage({ unit: playUnitName("deploy.yml"), host: "10.0.0.1" });
const END = { end: { box: "a11y-worker-10", holder: "A11-1050", ask: "ta-1" }, unread: null };

function stand({ next = END as object, ran = { status: 0, output: STARTED } as Ran, down = [] as string[] } = {}) {
  const calls: string[][] = [];
  const deploys: string[][] = [];
  const lines: string[] = [];
  /** Each drift re-read, with the calls to the control machine that came before it. */
  const retaken: { boxes: string[]; after: number }[] = [];
  const deps = {
    call: (args: string[]) => {
      calls.push(args);
      if (down.includes(args[0]!)) throw new Error("no route");
      return JSON.stringify(args[0] === "trial-end-next" ? next : {});
    },
    pnpm: async (args: string[]) => { deploys.push(args); return ran; },
    log: (line: string) => { lines.push(line); },
    retake: (boxes: string[]) => { retaken.push({ boxes, after: calls.length }); },
  };
  return { calls, deploys, lines, retaken, deps };
}

test("one booked box: the documented put-back for that box alone, never --trial, then the report", async () => {
  const s = stand();
  assert.equal(await endIdle(s.deps), 0);
  assert.deepEqual(s.deploys, [["run", "fleet:deploy", "--", "--limit=a11y-worker-10", "--lease=fleet-trial-end:a11y-worker-10:ta-1", "--allow-protocol-change"]]);
  assert.deepEqual(s.calls, [["trial-end-next"], ["trial-end-done", "a11y-worker-10", "ok"]]);
});

test("A11-1166: the box's drift is read again once the report has let it go, whether the put-back worked or failed", async () => {
  for (const ran of [{ status: 0, output: STARTED }, { status: 4, output: `${STARTED}fatal: x\nPLAY RECAP\n` }]) {
    const s = stand({ ran });
    await endIdle(s.deps);
    assert.deepEqual(s.retaken, [{ boxes: ["a11y-worker-10"], after: 2 }]);
  }
});

test("A11-1166: nothing is read again when the play may still run, was not started, or the report was refused", async () => {
  for (const given of [{ ran: { status: null, output: STARTED } }, { ran: { status: 1, output: "Not deploying." } }, { down: ["trial-end-done"] }]) {
    const s = stand(given);
    await endIdle(s.deps);
    assert.deepEqual(s.retaken, [], JSON.stringify(given));
  }
});

test("nothing to end runs nothing, and an unread fleet says why", async () => {
  const s = stand({ next: { end: null, unread: "the ledger is unreadable" } });
  assert.equal(await endIdle(s.deps), 0);
  assert.deepEqual(s.deploys, []);
  assert.match(s.lines.join("\n"), /ledger is unreadable/);
});

test("a failure before the play started is not-started, after it is failed, with what fleet:deploy said", async () => {
  const cases: [Ran, string, RegExp][] = [
    [{ status: 1, output: "control plane: x\nthe control plane is on abc, not def. Not deploying.\n" }, "not-started", /exit 1: the control plane is on abc/],
    [{ status: 2, output: "REFUSING deploy.yml: it is already running\n  more\n" }, "not-started", /REFUSING deploy\.yml/],
    [{ status: 4, output: `${STARTED}fatal: [a11y-worker-10]: FAILED! => {}\nPLAY RECAP\n` }, "failed", /exit 4: fatal:/],
    [{ status: 0, output: "a dry run\n" }, "not-started", /dry run/],
  ];
  for (const [ran, outcome, reason] of cases) {
    const s = stand({ ran });
    assert.equal(await endIdle(s.deps), 0);
    const [, box, said, why] = s.calls[1]!;
    assert.deepEqual([box, said], ["a11y-worker-10", outcome]);
    assert.match(why!, reason);
  }
});

test("a deploy that could not be run at all is not-started", async () => {
  const s = stand();
  assert.equal(await endIdle({ ...s.deps, pnpm: () => Promise.reject(new Error("spawn pnpm ENOENT")) }), 0);
  assert.deepEqual(s.calls[1]!.slice(2), ["not-started", "fleet:deploy was stopped: spawn pnpm ENOENT"]);
});

test("a box with our NVDA the release refuses names own-nvda.yml, and no reason is over the control machine's limit", () => {
  const nvda = reasonOf({ status: 4, output: `fatal: ${"x".repeat(500)} \`own-nvda.yml --limit=w\`` });
  assert.match(nvda, /own-nvda\.yml/);
  assert.ok(nvda.length <= 200);
  assert.equal(reasonOf({ status: 1, output: `REFUSING ${"y".repeat(500)}` }).length, 200);
});

test("a control machine that cannot be asked or told exits 1; a lost report is sent three times", async () => {
  const unasked = stand({ down: ["trial-end-next"] });
  assert.equal(await endIdle(unasked.deps), 1);
  assert.deepEqual(unasked.deploys, []);
  const untold = stand({ down: ["trial-end-done"] });
  assert.equal(await endIdle(untold.deps), 1);
  assert.equal(untold.calls.filter(([verb]) => verb === "trial-end-done").length, 3);
});

test("a box name that is not one is never put on a command line", async () => {
  const s = stand({ next: { end: { box: "w2;reboot", holder: "A11-1", ask: "a" }, unread: null } });
  assert.equal(await endIdle(s.deps), 1);
  assert.deepEqual(s.deploys, []);
});

test("A11-1094: an ask id that is not one word is never put on a command line either", async () => {
  const s = stand({ next: { end: { box: "w2", holder: "A11-1", ask: "a b;reboot" }, unread: null } });
  assert.equal(await endIdle(s.deps), 1);
  assert.deepEqual(s.deploys, []);
});

test("a play that may still be running is reported to nobody, so its box stays booked", async () => {
  for (const ran of [
    { status: null, output: STARTED },
    { status: 4, output: `${STARTED}the follow ran out\n` },
    { status: 255, output: "\n  deploy.yml FAILED TO START (exit 255).\n" },
  ]) {
    const s = stand({ ran });
    assert.equal(await endIdle(s.deps), 0);
    assert.deepEqual(s.calls, [["trial-end-next"]]);
  }
});

/** The refusal as `fleet:deploy` really words it, for boxes off the network. */
const hold = (off: string[], unknown: string[] = []): Ran => ({ status: 2, output: linkGate({ chosen: "deploy.yml", gate: { hold: true, off, unknown }, allowOffline: [] }).refusal! });

/** A stand-in whose commands answer in turn. */
function inTurn(...answers: Ran[]) {
  const s = stand();
  s.deps.pnpm = async (args: string[]) => { s.deploys.push(args); return answers.shift()!; };
  return s;
}

const OK = { status: 0, output: STARTED };

test("other boxes off the network are named to the deploy, and the box is not woken", async () => {
  const s = inTurn(hold(["a11y-worker-2"], ["a11y-worker-3"]), OK);
  assert.equal(await endIdle(s.deps), 0);
  assert.deepEqual(s.deploys[1], ["run", "fleet:deploy", "--", "--limit=a11y-worker-10", "--lease=fleet-trial-end:a11y-worker-10:ta-1", "--allow-protocol-change", "--allow-offline=a11y-worker-2", "--allow-offline=a11y-worker-3"]);
  assert.equal(s.deploys.length, 2);
  assert.deepEqual(s.calls[1], ["trial-end-done", "a11y-worker-10", "ok"]);
});

test("A11-1163: the box itself is woken by the deploy, so it is neither woken here nor named as offline", async () => {
  const s = inTurn(hold(["a11y-worker-10", "a11y-worker-2"]), OK);
  assert.equal(await endIdle(s.deps), 0);
  assert.deepEqual(s.deploys.map((args) => args[1]), ["fleet:deploy", "fleet:deploy"]);
  assert.deepEqual(s.deploys[1]!.slice(6), ["--allow-offline=a11y-worker-2"]);
});

test("A11-1163: a deploy that could not wake its box is reported as not started, and nothing is asked twice", async () => {
  const s = inTurn({ status: 2, output: "REFUSING deploy.yml: did not come up: a11y-worker-10. Nothing was started." });
  assert.equal(await endIdle(s.deps), 0);
  assert.equal(s.deploys.length, 1);
  assert.equal(s.calls[1]![2], "not-started");
});

test("A11-1108: the asleep refusal names its boxes, alone and beside a hold", () => {
  const refusal = (hold: boolean, off: string[]) =>
    linkGate({ chosen: "deploy.yml", gate: { hold, off, unknown: [], asleep: ["a11y-worker-10"] }, allowOffline: [], limitFlag: "a11y-worker-10" }).refusal!;
  assert.deepEqual(heldBoxes(refusal(false, [])), ["a11y-worker-10"]);
  assert.deepEqual(heldBoxes(refusal(true, ["a11y-worker-2"])), ["a11y-worker-2", "a11y-worker-10"]);
});

test("a command that could not be run started nothing, whatever it says; a stopped one may be running", () => {
  const unrun: Ran = { status: null, output: STARTED, neverRan: true };
  assert.deepEqual([outcomeOf(unrun), mayStillRun(unrun)], ["not-started", false]);
  assert.equal(mayStillRun({ status: null, output: "" }), true);
});

test("only a layer-2 refusal names held boxes, and only box names", () => {
  assert.deepEqual(heldBoxes("  off the network:  w2\n"), []);
  assert.deepEqual(heldBoxes("holds this write at layer 2\n  off the network:  w2, $(x)\n  unknown:          none\n"), ["w2"]);
});

test("a refusal that names no box, or one after the play started, is not asked again", async () => {
  for (const ran of [{ status: 2, output: "REFUSING deploy.yml: a hold" }, { status: 4, output: `${STARTED}${hold(["a11y-worker-2"]).output}\nPLAY RECAP` }]) {
    const s = stand({ ran });
    assert.equal(await endIdle(s.deps), 0);
    assert.equal(s.deploys.length, 1);
  }
});

test("a command that said nothing still gets a reason, and the journal gets it", async () => {
  assert.equal(reasonOf({ status: 1, output: "" }), "fleet:deploy exit 1: it printed nothing");
  const s = stand({ ran: { status: 1, output: "" } });
  await endIdle(s.deps);
  assert.equal(s.lines.at(-1), "a11y-worker-10: not-started: fleet:deploy exit 1: it printed nothing");
});

test("every command of one put-back shares one limit", async () => {
  const limits: number[] = [];
  let now = 1000;
  const s = inTurn(hold(["a11y-worker-2"]), OK);
  const answer = s.deps.pnpm;
  await endIdle({ ...s.deps, now: () => now, pnpm: async (args: string[], timeoutMs: number) => { limits.push(timeoutMs); now += 60_000; return answer(args); } });
  assert.deepEqual(limits, [DEPLOY_LIMIT_MS, DEPLOY_LIMIT_MS - 60_000]);
});

/** The program as the unit runs it, with stand-ins for `ssh` and `pnpm` first on the PATH. 192.0.2.1 is nobody's address (RFC 5737). */
function program(ssh: string, pnpm: string) {
  const dir = mkdtempSync(join(tmpdir(), "end-idle-"));
  // `systemctl` fails: should a run ever take this host for the control machine, no unit of this host is started.
  for (const [name, body] of [["ssh", ssh], ["pnpm", pnpm], ["systemctl", "exit 1"]] as const) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  // Started from the temp folder, so that `pnpm` runs in the checkout only because the program says so.
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./end-idle.ts", import.meta.url))], { cwd: dir, encoding: "utf8", timeout: 30_000,
    env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, LOG: join(dir, "log"), A11Y_CONTROL_HOST: "192.0.2.1", A11Y_PVE_KEY: join(dir, "key") } });
  let log = "";
  try { log = readFileSync(join(dir, "log"), "utf8"); } catch { /* nothing was run */ }
  rmSync(dir, { recursive: true, force: true });
  return { ...run, log };
}

const SSH = `for last; do :; done
echo "$last" >> "$LOG"
case "$last" in *trial-end-next*) echo '{"end":{"box":"w2","holder":"A11-1","ask":"a"},"unread":null}';; *) echo '{}';; esac`;

test("the program asks over ssh, runs pnpm in this checkout, passes its output on and reports", () => {
  const run = program(SSH, `sleep 0.3; echo "pnpm $* in $PWD" >> "$LOG"; echo "out words"; echo "REFUSING: err words" >&2; exit 2`);
  assert.equal(run.status, 0, run.stderr);
  const root = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
  assert.ok(run.log.includes(`pnpm run fleet:deploy -- --limit=w2 --lease=fleet-trial-end:w2:a --allow-protocol-change in ${root}\n`), run.log);
  assert.match(run.stdout, /out words\n[\s\S]*w2: not-started: fleet:deploy exit 2: REFUSING: err words/);
  assert.match(run.stdout, /REFUSING: err words\n/);
  assert.match(run.log, /'trial-end-done' 'w2' 'not-started'/);
});

test("A11-1166: the program reads the box's drift again over ssh, after its report", () => {
  const run = program(SSH, `echo "${STARTED.trim()}"`);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.log, /'trial-end-done' 'w2' 'ok'[\s\S]*systemctl start a11y-fleet-drift\.service/);
});

test("the program: a control machine that answers with an error is said, and nothing is run", () => {
  const run = program(`echo "warning" >&2; echo "no such verb" >&2; exit 2`, `echo ran >> "$LOG"`);
  assert.equal(run.status, 1);
  assert.match(run.stdout, /could not ask which trial may end: no such verb\n/);
  assert.equal(run.log, "");
  assert.match(program("exit 3", "true").stdout, /could not ask which trial may end: exit 3\n/);
});

test("a command of this checkout is stopped at its limit, and reads as maybe still running", async () => {
  const dir = mkdtempSync(join(tmpdir(), "end-idle-limit-"));
  writeFileSync(join(dir, "pnpm"), "#!/bin/sh\nexec sleep 5\n");
  chmodSync(join(dir, "pnpm"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  try {
    const ran = await pnpmHere(["run", "fleet:deploy"], 200);
    assert.equal(ran.status, null);
    assert.equal(mayStillRun(ran), true);
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A11-1094: the put-back runs under the lease `trial-end-next` took, which is named as `decide.ts` names it", () => {
  assert.equal(endLease("a11y-worker-10", "ta-1"), endHolder({ box: "a11y-worker-10", id: "ta-1" }));
});

test("A11-1154: a put-back that ran from the control machine's commit is judged as before", () => {
  const moved = "  running the program and the plays of control 0123456789ab, the commit the control machine is on.\n"
    + "  the control machine is now on ba9876543210, where 1 file(s) a play reads differ. Nothing was started.\n  control moved on the control machine before the play started: trying again from the new commit.\n";
  const started = startedMessage({ unit: playUnitName("deploy.yml"), host: "h" });
  for (const ran of [{ status: 0, output: moved + started }, { status: 2, output: `${moved}REFUSING deploy.yml: x.\n` }]) {
    const plain = { status: ran.status, output: ran.output.replace(moved, "") };
    assert.deepEqual([outcomeOf(ran), mayStillRun(ran), reasonOf(ran)], [outcomeOf(plain), mayStillRun(plain), reasonOf(plain)]);
  }
});
