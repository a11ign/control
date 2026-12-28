/** THE PROGRAM THAT PUTS A BOX BACK (A11-1092), with a stand-in for the control machine and for the deploy. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkGate } from "../fleet-playbook.ts";
import { playUnitName, startedMessage } from "../fleet-play-unit.ts";
import { endIdle, reasonOf } from "./end-idle.ts";
import type { Ran } from "./end-idle.ts";

const STARTED = startedMessage({ unit: playUnitName("deploy.yml"), host: "10.0.0.1" });
const END = { end: { box: "a11y-worker-10", holder: "A11-1050", ask: "ta-1" }, unread: null };

function stand({ next = END as object, ran = { status: 0, output: STARTED } as Ran, down = [] as string[] } = {}) {
  const calls: string[][] = [];
  const deploys: string[][] = [];
  const lines: string[] = [];
  const deps = {
    call: (args: string[]) => {
      calls.push(args);
      if (down.includes(args[0]!)) throw new Error("no route");
      return JSON.stringify(args[0] === "trial-end-next" ? next : {});
    },
    pnpm: async (args: string[]) => { deploys.push(args); return ran; },
    log: (line: string) => { lines.push(line); },
  };
  return { calls, deploys, lines, deps };
}

test("one booked box: the documented put-back for that box alone, never --trial, then the report", async () => {
  const s = stand();
  assert.equal(await endIdle(s.deps), 0);
  assert.deepEqual(s.deploys, [["run", "fleet:deploy", "--", "--limit=a11y-worker-10", "--allow-protocol-change"]]);
  assert.deepEqual(s.calls, [["trial-end-next"], ["trial-end-done", "a11y-worker-10", "ok"]]);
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
  assert.deepEqual(s.deploys[1], ["run", "fleet:deploy", "--", "--limit=a11y-worker-10", "--allow-protocol-change", "--allow-offline=a11y-worker-2", "--allow-offline=a11y-worker-3"]);
  assert.equal(s.deploys.length, 2);
  assert.deepEqual(s.calls[1], ["trial-end-done", "a11y-worker-10", "ok"]);
});

test("the box itself off the network is woken first and never named as offline", async () => {
  const s = inTurn(hold(["a11y-worker-10", "a11y-worker-2"]), { status: 0, output: "up" }, OK);
  assert.equal(await endIdle(s.deps), 0);
  assert.deepEqual(s.deploys[1], ["run", "fleet:wake", "--", "a11y-worker-10"]);
  assert.deepEqual(s.deploys[2]!.slice(5), ["--allow-offline=a11y-worker-2"]);
});

test("a box that does not wake is not deployed to, and is tried again later", async () => {
  const s = inTurn(hold(["a11y-worker-10"]), { status: 1, output: "no answer" });
  assert.equal(await endIdle(s.deps), 0);
  assert.equal(s.deploys.length, 2);
  assert.deepEqual(s.calls[1]!.slice(2), ["not-started", "fleet:deploy exit 2: REFUSING: a11y-worker-10 is off the network and fleet:wake did not bring it back"]);
});
