/** The four units that read `/root/control` bring it to `main` through `follow.ts` first (A11-839). The shipped line is RUN: a line that never started the program would read well. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { CONTROL_STATE_DIR } from "./state.ts";
import { inSandbox, lockfile } from "./sandbox.fixture.ts";
import type { Sandbox } from "./sandbox.fixture.ts";

const UNIT_FILES = new URL("../../ansible/files/", import.meta.url);
const LOADER = "--import /opt/a11y-tsx/node_modules/tsx/dist/esm/index.mjs ";
/** `stops`: a follow that failed stops the unit, so that it does not read an old manifest. The other two go on with the tree they have. */
const FOLLOWERS = [
  { unit: "a11y-fleet-auto-off.service", stops: false },
  { unit: "a11y-fleet-drift.service", stops: true },
  { unit: "a11y-fleet-freeze-daily.service", stops: false },
  { unit: "a11y-fleet-sweep.service", stops: true },
];

/** A unit's lines as systemd reads them: no comments, and continuations joined. */
const linesOf = (unit: string): string[] =>
  readFileSync(new URL(unit, UNIT_FILES), "utf8").split("\n").filter((line) => !line.startsWith("#")).join("\n").replace(/\s*\\\n\s*/g, " ").split("\n");
const valuesOf = (unit: string, key: string): string[] => linesOf(unit).filter((line) => line.startsWith(`${key}=`)).map((line) => line.slice(key.length + 1));

function onlyStepOf(unit: string): string {
  const steps = valuesOf(unit, "ExecStartPre");
  assert.equal(steps.length, 1, `${unit} has one step before its program`);
  return steps[0]!;
}

/** Run a unit's step in the sandbox: its shell and its words, with this machine's node (which needs no loader) and the sandbox's checkout for the control machine's. */
function runStep(box: Sandbox, step: string) {
  const script = /^-?\/bin\/sh -c '([^']*)'$/.exec(step)?.[1] ?? "";
  assert.ok(script.includes(LOADER), `the step is one quoted shell script that names the loader: ${step}`);
  const here = script.replace(LOADER, "").replace("/usr/bin/node", process.execPath).replaceAll("/root/control", box.checkout);
  return spawnSync("/bin/sh", ["-c", here], { cwd: box.root, encoding: "utf8", env: box.env });
}

for (const { unit, stops } of FOLLOWERS) {
  test(`${unit}: its one ExecStartPre brings the tree to main with its packages`, () => inSandbox((box) => {
    const next = box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
    const step = runStep(box, onlyStepOf(unit));
    assert.equal(step.status, 0, step.stderr);
    assert.deepEqual([box.head(), box.packages()], [next, lockfile(2)]);
  }));

  test(`${unit}: a failed install keeps the old tree and packages, and ${stops ? "stops the unit" : "does not stop it"}`, () => inSandbox((box) => {
    const old = box.head();
    box.commit(box.origin, { "pnpm-lock.yaml": lockfile(2) });
    box.installs({ fails: true });
    assert.equal(runStep(box, onlyStepOf(unit)).status, 1, "the step says that it failed, and the `-` decides what that means");
    assert.equal(onlyStepOf(unit).startsWith("-"), !stops);
    assert.deepEqual([box.head(), box.packages()], [old, lockfile(1)]);
  }));

  test(`${unit}: systemd makes the state folder the program writes to`, () => {
    assert.ok(valuesOf(unit, "StateDirectory").includes(CONTROL_STATE_DIR.replace("/var/lib/", "")));
  });
}

test("no other unit moves /root/control: every unit that merges or follows is one of the four, or serves another checkout", () => {
  const movers = readdirSync(UNIT_FILES).filter((name) => name.endsWith(".service"))
    .filter((name) => linesOf(name).some((line) => /git merge|git pull|checkout-follow\/follow\.ts/.test(line)));
  assert.deepEqual(movers.sort(), ["a11y-bootstrap.service", ...FOLLOWERS.map(({ unit }) => unit)].sort());
  assert.deepEqual(valuesOf("a11y-bootstrap.service", "WorkingDirectory"), ["/root/fleet-bootstrap"]);
});
