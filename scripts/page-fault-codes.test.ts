/**
 * THE FAULT CODES CONTROL WRITES ARE THE PINNED WORKER'S (A11-843), but for the few ahead of the pin (`AHEAD_OF_PIN`). Here and not beside `page-faults.ts`: `src/` is tested laid over the core, which
 * resolves its own older `@a11ign/screenreader-worker`, and only this repository's install holds the release `deploy-pins.json` names. Never import the
 * package's index: it loads guidepup, which throws on Linux.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { FAULT } from "@a11ign/screenreader-worker/capture-faults";
import { EITHERS_FAULT, HANDED_ON_FAULT, PAGE_FAULT } from "../src/fleet-jobs/page-faults.ts";

/**
 * Codes written ahead of the pin: a published worker release has them, the installed one does not yet. The change that pins a release holding one takes
 * it off this list, and the test below fails until it does.
 */
const AHEAD_OF_PIN: readonly string[] = ["PAGE_NEVER_ANSWERED"];

const written: Record<string, string> = { ...PAGE_FAULT, ...EITHERS_FAULT, ...HANDED_ON_FAULT };
const workers: Record<string, string> = FAULT;

test("every code written in page-faults.ts is the installed worker's code of the same name, unless it is ahead of the pin", () => {
  for (const [name, code] of Object.entries(written)) {
    if (!AHEAD_OF_PIN.includes(name)) assert.equal(workers[name], code, name);
  }
});

test("a code ahead of the pin is written in page-faults.ts and is not in the installed worker", () => {
  for (const name of AHEAD_OF_PIN) {
    assert.ok(name in written, `${name} is not written in page-faults.ts: take it off AHEAD_OF_PIN`);
    assert.equal(workers[name], undefined, `the installed worker has ${name}: take it off AHEAD_OF_PIN`);
    assert.ok(!Object.values(workers).includes(written[name]!), `the installed worker has ${written[name]} under another name`);
  }
});
