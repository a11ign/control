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
const AHEAD_OF_PIN: readonly string[] = [];

/**
 * The worker's codes that are the box's on purpose (A11-1255). Control treats a code it does not know as the box's, so a new one would do that with nobody
 * told: the change that moves the pin names each new code here or in `page-faults.ts`.
 */
const BOX_FAULTS: readonly string[] = [
  "SCREEN_READER_MUTE", "SCREEN_READER_START_FAILED",
  "OWN_NVDA_NOT_INSTALLED", "OWN_NVDA_SOCKET_CLOSED", "OWN_NVDA_NO_GESTURE", "OWN_NVDA_NO_SCRIPT_DONE", "OWN_NVDA_FROZEN", "OWN_NVDA_EVENTS_LOST",
  "OWN_NVDA_BUILD_OUTDATED", "OWN_NVDA_FOCUS_MODE", "OWN_NVDA_NO_DOCUMENT",
  "READ_ONLY_BLANK", "READ_THROUGH_UIA", "PAGE_UNREACHABLE", "WRONG_PAGE", "HARD_TIMEOUT", "LOW_MEMORY", "BROWSER_STATE_NOT_CLEARED", "BROWSER_LOST",
  "EDGE_FROZEN",
  "AUTH_REFUSED_REMOTE_WORKER", "AUTH_LOGIN_FAILED", "AUTH_CREDENTIAL_MISSING", "AUTH_LITERAL_SECRET", "AUTH_SESSION_LOST", "AUTH_CHALLENGE_DETECTED",
  "AUTH_STATE_EXPIRED",
];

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

test("every code the installed worker has is classified once: in page-faults.ts, or here as the box's", () => {
  const classes = [...Object.keys(PAGE_FAULT), ...Object.keys(EITHERS_FAULT), ...Object.keys(HANDED_ON_FAULT), ...BOX_FAULTS];
  for (const name of Object.keys(workers)) {
    assert.equal(classes.filter((classed) => classed === name).length, 1,
      `the worker's ${name} (${workers[name]}) must be in exactly one place: classify it in src/fleet-jobs/page-faults.ts, or in BOX_FAULTS here as the box's`);
  }
  for (const name of BOX_FAULTS) assert.ok(name in workers, `${name} is not a code of the installed worker: take it off BOX_FAULTS`);
});
