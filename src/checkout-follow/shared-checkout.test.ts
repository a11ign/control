/** A11-1246: `follow.ts` does not move the checkout under a run that has passed the checkout step, and changes it only under the step's lock. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { FLEET_LOCK_PATH } from "../fleet-lock.ts";
import { follow } from "./follow.ts";
import { inSandbox, lockfile, withEnvOf, type Sandbox } from "./sandbox.fixture.ts";
import { FLEET_LOCK_FILE, PASSED_FILE, STEP_LOCK_FILE, takeStepLock } from "./shared-checkout.ts";

const HOUR = 3_600_000;

function record(box: Sandbox, name: string, text: unknown): void {
  mkdirSync(join(box.checkout, "runs"), { recursive: true });
  writeFileSync(join(box.checkout, name), typeof text === "string" ? text : JSON.stringify(text));
}
const claim = (box: Sandbox, holder: string, over: { expiresAt?: number; endedAt?: number } = {}): void =>
  record(box, FLEET_LOCK_FILE, { claims: [{ holder, expiresAt: Date.now() + HOUR, ...over }] });

/** `main` has moved, and a run has passed the step. */
function behindWithPassedRun(box: Sandbox, run: { holder: string; until?: number }): { old: string; next: string } {
  const old = box.head();
  const next = box.commit(box.origin, { "other.txt": "x" });
  record(box, PASSED_FILE, [run]);
  return { old, next };
}

const followHere = (box: Sandbox, stepLockWaitSeconds = 0): number =>
  withEnvOf(box, () => follow({ copy: "control", checkout: box.checkout, statePath: box.statePath("control"), stepLockWaitSeconds }));

test("the fleet lock it reads is the one the fleet writes", () => {
  assert.equal(`${CONTROL_PLANE_CHECKOUT_PATH}/${FLEET_LOCK_FILE}`, FLEET_LOCK_PATH);
});

test("a run has passed the step and its claim is open: the tree stays until the claim ends", () => inSandbox((box) => {
  claim(box, "a");
  const { old, next } = behindWithPassedRun(box, { holder: "a" });
  const run = box.follow();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /a run has passed the checkout step \(a\)/);
  assert.deepEqual([box.head(), box.state().waiting, box.state().failure], [old, "play-running", null]);
  assert.ok(box.state().behindSince, "it still asks main");
  claim(box, "a", { endedAt: Date.now() });
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), next);
}));

test("an expired claim holds nothing", () => inSandbox((box) => {
  claim(box, "a", { expiresAt: Date.now() - 1 });
  const { next } = behindWithPassedRun(box, { holder: "a" });
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), next);
}));

test("a run with no claim holds the tree until its `until`", () => inSandbox((box) => {
  const { old, next } = behindWithPassedRun(box, { holder: "a", until: Date.now() + HOUR });
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), old);
  record(box, PASSED_FILE, [{ holder: "a", until: Date.now() - 1 }]);
  assert.equal(box.follow().status, 0);
  assert.equal(box.head(), next);
}));

test("a run that passes the step while the packages install stops the tree and the packages", () => inSandbox((box) => {
  const old = box.head();
  box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  const passed = join(box.checkout, PASSED_FILE);
  box.installs({ then: `mkdir -p ${join(box.checkout, "runs")}; echo '[{"holder":"late","until":${Date.now() + HOUR}}]' > ${passed}` });
  const run = box.follow();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\(late\)/);
  assert.deepEqual([box.head(), box.packages(), box.calls("corepack").length], [old, lockfile(1), 1]);
}));

test("a checkout moved by a run while the packages install is left for the next run", () => inSandbox((box) => {
  box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
  box.installs({ then: `git -C ${box.checkout} -c user.name=t -c user.email=t@t commit --quiet --allow-empty -m moved` });
  const run = box.follow();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /a run moved the checkout from/);
  assert.equal(box.packages(), lockfile(1));
}));

test("while a run holds the step's lock nothing moves; the next run moves it", () => inSandbox((box) => {
  const old = box.head();
  const next = box.commit(box.origin, { "other.txt": "x" });
  const held = takeStepLock(box.checkout, 0);
  try { assert.equal(followHere(box), 0); } finally { held!.release(); }
  assert.deepEqual([box.head(), box.state().waiting], [old, "play-running"]);
  assert.equal(followHere(box), 0);
  assert.equal(box.head(), next);
}));

test("the step's lock is held while the follower asks for plays the last time", () => inSandbox((box) => {
  box.commit(box.origin, { "other.txt": "x" });
  const tries = join(box.root, "tries");
  mkdirSync(join(box.checkout, "runs"), { recursive: true });
  box.program("systemctl", `flock -n ${join(box.checkout, STEP_LOCK_FILE)} true && echo free >> ${tries} || echo taken >> ${tries}`);
  assert.equal(box.follow().status, 0);
  assert.deepEqual(readFileSync(tries, "utf8").trim().split("\n"), ["free", "taken"]);
}));

for (const name of [PASSED_FILE, FLEET_LOCK_FILE]) {
  test(`${name} is not JSON: nothing moves, and it is a failure`, () => inSandbox((box) => {
    const old = box.head();
    box.commit(box.origin, { "other.txt": "x" });
    record(box, name, "{");
    assert.equal(box.follow().status, 1);
    assert.deepEqual([box.head(), box.state().failure?.step], [old, "plays"]);
  }));
}
