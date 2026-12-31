/**
 * EVERY BOX GETS THE PINNED BUILD OF OUR NVDA (A11-933): the step of `deploy.yml` and the step of the worker role, each read from its own file and run against
 * the fake boxes of `fleet.fixture.ts`. A capture that names no reader is read by ours, so a box these steps missed could not capture.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { ANSIBLE, BUILD, installedFiles, ONE_BOX, playTest } from "./fleet.fixture.ts";

type Step = Record<string, unknown> & { name: string };
const read = (file: string): unknown => parse(readFileSync(join(ANSIBLE, file), "utf8"), { merge: true });
const installs = (step: Step): boolean => JSON.stringify(step["ansible.builtin.include_tasks"] ?? "").includes("install-own-nvda.yml");
const only = (steps: Step[]): number => {
  const found = steps.flatMap((step, at) => (installs(step) ? [at] : []));
  assert.equal(found.length, 1);
  return found[0]!;
};
const DEPLOY = (read("deploy.yml") as { tasks: Step[] }[])[0]!.tasks;
const ROLE = read("roles/worker/tasks/main.yml") as Step[];

playTest("the deploy's step and the role's put the pinned build on, and find it there the next time", async (fleet) => {
  const steps = [{ step: DEPLOY[only(DEPLOY)]!, ofRole: false }, { step: ROLE[only(ROLE)]!, ofRole: true }];
  for (const { step, ofRole } of steps) {
    const first = await fleet.runStep(step, { ofRole }, ...ONE_BOX);
    assert.equal(first.status, 0, first.output);
    assert.deepEqual(installedFiles(fleet.installed), BUILD, first.output);
    const again = await fleet.runStep(step, { ofRole }, ...ONE_BOX);
    assert.match(again.output, /box-a +: ok=\d+ +changed=0 /, again.output);
    writeFileSync(join(fleet.installed, "library.zip"), "another build's");
  }
});

playTest("a trial's end puts the pinned build back", async (fleet) => {
  await fleet.run(...ONE_BOX);
  writeFileSync(join(fleet.installed, "library.zip"), "the trial's build");
  const back = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=pinned");
  assert.equal(back.status, 0, back.output);
  assert.deepEqual(installedFiles(fleet.installed), BUILD, back.output);
});

playTest("the deploy's step does nothing on a trial or where the next play puts a build on, and the role's nothing in a dry run", async (fleet) => {
  const cases = [
    { step: DEPLOY[only(DEPLOY)]!, args: ["-e", "a11y_trial_version=0.46.0"] }, { step: DEPLOY[only(DEPLOY)]!, args: ["-e", "own_nvda_follows=true"] },
    { step: ROLE[only(ROLE)]!, args: ["--check"] },
  ];
  for (const { step, args } of cases) {
    const run = await fleet.runStep(step, {}, ...ONE_BOX, ...args);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /box-a +: ok=0 +changed=0 .*skipped=1/, run.output);
  }
});

test("the build goes on after the release that judges it is installed, and before the worker starts on it", () => {
  const at = (steps: Step[], name: string): number => {
    const found = steps.findIndex((step) => step.name === name);
    assert.notEqual(found, -1, name);
    return found;
  };
  assert.ok(at(DEPLOY, "Each layer is ON its pin after the install, laid or cloned") < only(DEPLOY) && only(DEPLOY) < at(DEPLOY, "Restart the worker task"));
  assert.ok(at(ROLE, "Dependencies, guidepup and NVDA") < only(ROLE) && only(ROLE) < at(ROLE, "Scheduled tasks"));
});
