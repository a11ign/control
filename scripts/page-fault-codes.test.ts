/**
 * THE FAULT CODES CONTROL WRITES ARE THE PINNED WORKER'S (A11-843). Here and not beside `page-faults.ts`: `src/` is tested laid over the core, which
 * resolves its own older `@a11ign/screenreader-worker`, and only this repository's install holds the release `deploy-pins.json` names. Never import the
 * package's index: it loads guidepup, which throws on Linux.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { FAULT } from "@a11ign/screenreader-worker/capture-faults";
import { EITHERS_FAULT, HANDED_ON_FAULT, PAGE_FAULT } from "../src/fleet-jobs/page-faults.ts";

test("every code written in page-faults.ts is the worker package's code of the same name", () => {
  const workers: Record<string, string> = FAULT;
  for (const [name, code] of Object.entries({ ...PAGE_FAULT, ...EITHERS_FAULT, ...HANDED_ON_FAULT })) assert.equal(workers[name], code, name);
});
