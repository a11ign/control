/** A11-766: `fleet job status` reads the real answer of a done job, and names an answer cut short as unreadable, not unreached. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXIT, main, realDeps } from "./cli.ts";
import type { Transport } from "./cli.ts";

const ANSWER = new URL("./fixtures/a11-766-done-job-status.json", import.meta.url).pathname;
const ID = "fj-20261220T135136Z-060504";

function run(transport: Transport, args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  return main(args, { ...realDeps(), transport, out: (t) => { out += t; }, err: (t) => { err += t; } }).then((code) => ({ code, out, err }));
}

test("`fleet job status` reads the real answer of a done job", async () => {
  const r = await run(() => ({ file: "cat", args: [ANSWER] }), ["job", "status", ID, "--json"]);
  assert.equal(r.code, EXIT.OK);
  assert.equal((JSON.parse(r.out) as { state: string }).state, "done");
});

test("an answer cut short is named as unreadable, not unreached", async () => {
  const r = await run(() => ({ file: "head", args: ["-c", "16384", ANSWER] }), ["job", "status", ID, "--json"]);
  assert.equal(r.code, EXIT.USAGE);
  assert.match(r.err, /answered, but its answer is not whole JSON \(16384 bytes/);
  assert.doesNotMatch(r.err, /could not reach/);
});
