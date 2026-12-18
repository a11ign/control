/** A11-699: a trial deploy reports each box, on recorded Ansible output. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { trialEnding, trialOutcome, trialReport, TRIAL_PARTIAL_EXIT } from "./trial-recap.ts";

const recap = (...lines: string[]) => `PLAY [Deploy a trial worker release to the named boxes, dropping any that fails] ***\n\nPLAY RECAP *********************************************************************\n${lines.join("\n")}\n`;
const OK = (box: string) => `${box.padEnd(26)}: ok=18   changed=4    unreachable=0    failed=0    skipped=2    rescued=0    ignored=0   `;
const FAILED = (box: string) => `${box.padEnd(26)}: ok=6    changed=1    unreachable=0    failed=1    skipped=0    rescued=0    ignored=0   `;
const UNREACHABLE = (box: string) => `${box.padEnd(26)}: ok=0    changed=0    unreachable=1    failed=0    skipped=0    rescued=0    ignored=0   `;
const BOXES = ["a11y-worker-6", "a11y-worker-7", "a11y-worker-8"];

test("every named box in the recap with no failure is deployed", () => {
  const log = recap(OK("a11y-worker-6"), OK("a11y-worker-7"), OK("a11y-worker-8"));
  assert.deepEqual(trialOutcome({ boxes: BOXES, log }), { deployed: BOXES, dropped: [] });
  assert.deepEqual(trialEnding({ boxes: BOXES, log, release: "nvda-worker@0.19.4", code: "abc" }).exit, null, "all deployed: the ordinary ending stands");
});

test("a box that failed is dropped with its first fatal message, and the others are deployed", () => {
  const log = `fatal: [a11y-worker-7]: FAILED! => {"changed": false, "msg": "a11y-worker-7 is CAPTURING right now."}\nfatal: [a11y-worker-7]: FAILED! => {"msg": "later"}\n`
    + recap(OK("a11y-worker-6"), FAILED("a11y-worker-7"), OK("a11y-worker-8"));
  const outcome = trialOutcome({ boxes: BOXES, log });
  assert.deepEqual(outcome.deployed, ["a11y-worker-6", "a11y-worker-8"]);
  assert.deepEqual(outcome.dropped, [{ box: "a11y-worker-7", why: "failed: a11y-worker-7 is CAPTURING right now." }]);
});

test("a failure printed in the YAML result format (ansible.cfg) gives its msg from the indented line", () => {
  const log = "fatal: [a11y-worker-7]: FAILED! => changed=false\n  msg: a11y-worker-7 is CAPTURING right now.\n\nPLAY RECAP ***\n" + FAILED("a11y-worker-7") + "\n";
  assert.deepEqual(trialOutcome({ boxes: ["a11y-worker-7"], log }).dropped, [{ box: "a11y-worker-7", why: "failed: a11y-worker-7 is CAPTURING right now." }]);
});

test("a box that could not be reached is dropped as unreachable", () => {
  const log = `fatal: [a11y-worker-8]: UNREACHABLE! => {"changed": false, "msg": "Failed to connect to the host via ssh", "unreachable": true}\n`
    + recap(OK("a11y-worker-6"), OK("a11y-worker-7"), UNREACHABLE("a11y-worker-8"));
  assert.deepEqual(trialOutcome({ boxes: BOXES, log }).dropped, [{ box: "a11y-worker-8", why: "unreachable: Failed to connect to the host via ssh" }]);
});

test("a box with no recap line is dropped, saying the play never reached it", () => {
  const outcome = trialOutcome({ boxes: BOXES, log: recap(OK("a11y-worker-6"), OK("a11y-worker-7")) });
  assert.deepEqual(outcome.dropped, [{ box: "a11y-worker-8", why: "no PLAY RECAP line: the play never reached it" }]);
});

test("a recap line for a box that was not named is not a deployed box", () => {
  assert.deepEqual(trialOutcome({ boxes: ["a11y-worker-6"], log: recap(OK("a11y-worker-6"), OK("a11y-worker-2")) }).deployed, ["a11y-worker-6"]);
});

test("the report names each box and ends with the --boxes list a gate pastes into its capture job", () => {
  const log = recap(OK("a11y-worker-6"), FAILED("a11y-worker-7"), OK("a11y-worker-8"));
  const ending = trialEnding({ boxes: BOXES, log, release: "nvda-worker@0.19.4", code: "d1c98aa0" });
  assert.equal(ending.exit, TRIAL_PARTIAL_EXIT);
  assert.equal(TRIAL_PARTIAL_EXIT, 6);
  assert.equal(ending.report, [
    "  a11y-worker-6  deployed nvda-worker@0.19.4 (code d1c98aa0)",
    "  a11y-worker-7  DROPPED: PLAY RECAP shows failed=1 unreachable=0 ok=6",
    "  a11y-worker-8  deployed nvda-worker@0.19.4 (code d1c98aa0)",
    "  trial on 2 of 3 boxes; submit with --boxes a11y-worker-6,a11y-worker-8",
  ].join("\n"));
});

test("when no box took the release the ordinary ending stands, and the list is empty", () => {
  const log = recap(FAILED("a11y-worker-6"), UNREACHABLE("a11y-worker-7"), FAILED("a11y-worker-8"));
  const ending = trialEnding({ boxes: BOXES, log, release: "nvda-worker@0.19.4", code: "abc" });
  assert.equal(ending.exit, null);
  assert.match(ending.report, /trial on 0 of 3 boxes; submit with --boxes \(none\)/);
  assert.equal(trialReport({ boxes: [], outcome: { deployed: [], dropped: [] }, release: "r", code: "c" }), "  trial on 0 of 0 boxes; submit with --boxes (none)");
});
