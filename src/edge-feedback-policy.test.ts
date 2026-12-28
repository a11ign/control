/**
 * EDGE'S FEEDBACK BUTTON IS OFF BY POLICY (A11-1046). On a new profile Edge takes the button off its toolbar and says
 * "Send feedback button removed from toolbar", and every capture starts on a new profile, so the notice lands in the record.
 * `ansible/roles/worker/defaults/main.yml` holds the measurement.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const WORKER_DEFAULTS = fileURLToPath(new URL("../ansible/roles/worker/defaults/main.yml", import.meta.url));

test("the worker role's Edge policy sets UserFeedbackAllowed to 0", () => {
  const list = readFileSync(WORKER_DEFAULTS, "utf8").match(/^worker_edge_policy:\n((?:(?:[ \t].*)?\n)+)/m)?.[1];
  assert.ok(list, "positive control: the file declares worker_edge_policy");
  assert.match(list, /^ {2}- \{ name: HideFirstRunExperience, value: 1 \}$/m, "positive control: the block read is the list");
  assert.match(list, /^ {2}- \{ name: UserFeedbackAllowed, value: 0 \}$/m);
});
