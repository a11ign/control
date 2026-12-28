/**
 * THE FLEET GUIDE'S PART ON TRIAL BOXES (A11-1092). Here and not beside the commands, because `docs/` is not laid into the core the package's tests run in.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TRIAL_SUBCOMMANDS } from "../src/fleet-trial-waits/client.ts";

const guide = readFileSync(new URL("../docs/fleet-jobs.md", import.meta.url), "utf8");

test("the guide says how a ticket keeps a box it is not using", () => {
  assert.match(guide, /^#### Keeping a trial box you are not using$/m);
  assert.match(guide, /fleet trial keep \S+ --label \S+ --for \S+ --reason /);
});

test("every `fleet trial` command in the guide is one the CLI takes, and it names them all", () => {
  const named = [...new Set([...guide.matchAll(/fleet (?:-- )?trial (\w+)/g)].map((match) => match[1]!))];
  assert.deepEqual(named.sort(), [...TRIAL_SUBCOMMANDS].sort());
});
