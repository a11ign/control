/**
 * The `node:test` rule, linted with the pinned core's own eslint and against its own shim. `pnpm run check` names that core in `CONTROL_CHECK_CORE`;
 * without it the one kept for this checkout is used, and with none the tests are skipped, which is not a pass.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { keptFolder, keptRoot } from "./core.ts";
import { write } from "./fixtures.ts";
import { nodeTestRule, probeShim, type Shim } from "./node-test-rule.ts";

const kept = join(keptFolder(keptRoot(), fileURLToPath(new URL("../../", import.meta.url))), "core");
const core = process.env.CONTROL_CHECK_CORE || kept;
const skip = !existsSync(join(core, "node_modules/eslint")) && "no core here: run `pnpm run check --part=quick`";
const fromCore = createRequire(join(core, "package.json"));
const coreShim = (): Promise<Shim> => probeShim(fromCore.resolve("@a11ign/toolchain/node-test-shim"));

async function refusals(code: string, shim?: Shim): Promise<string[]> {
  const { Linter } = fromCore("eslint");
  const config = [{
    files: ["**/*.ts"],
    languageOptions: { parser: fromCore("typescript-eslint").parser },
    plugins: { control: { rules: { shim: nodeTestRule(shim ?? await coreShim()) } } },
    rules: { "control/shim": "error" },
  }];
  return new Linter().verify(code, config, { filename: "sample.test.ts" }).map((message: { message: string }) => message.message.split(". CI runs")[0]);
}

const REFUSED: Record<string, [string, RegExp]> = {
  "an import the shim does not have": ['import { suite } from "node:test";', /`suite` is not/],
  "a `mock.` member it does not have": ['import { mock } from "node:test"; mock.timers.enable();', /`mock\.timers` is not/],
  "a `test.mock.` member it does not have": ['import test from "node:test"; test.mock.module("x");', /`test\.mock\.module` is not/],
  "a member of a namespace import": ['import * as nt from "node:test"; nt.snapshot.setResolveSnapshotPath();', /`nt\.snapshot` is not/],
  "a member of `describe`": ['import { describe } from "node:test"; describe.skip("x", () => {});', /`describe\.skip` is not/],
  "`run`": ['import { run } from "node:test";', /`run` is not/],
  "`t.mock`": ['import { test } from "node:test"; test("x", (t) => { t.mock.method(a, "b"); });', /`t\.mock` is not/],
  "`t.test`, through a conditional runner": ['import { test } from "node:test"; (has ? test : test.skip)("x", async (t) => { await t.test("y"); });', /`t\.test` is not/],
  "`t.after`, through an alias": ['import { it } from "node:test"; const serial = it; serial("x", function (t) { t.after(stop); });', /`t\.after` is not/],
  "`t.todo`, which the shim refuses": ['import { test } from "node:test"; test("x", (t) => { t.todo(); });', /`t\.todo` is not/],
  "a destructured context member": ['import { test } from "node:test"; test("x", ({ mock }) => { mock.fn(); });', /`t\.mock` is not/],
  "a context member destructured in the body": ['import { test } from "node:test"; test("x", (t) => { const { after } = t; });', /`t\.after` is not/],
  "a computed context member": ['import { test } from "node:test"; test("x", (t) => { t[which](); });', /`t\.\[computed\]` is not/],
  "a context handed on whole": ['import { test } from "node:test"; test("x", (t) => { helper(t); });', /handed on whole/],
  "the rest of a destructured context": ['import { test } from "node:test"; test("x", ({ ...rest }) => {});', /handed on whole/],
  "a body written elsewhere in the file": ['import { test } from "node:test"; function body(t) { t.mock.fn(); } test("x", body);', /`t\.mock` is not/],
  "a test option the shim does not map": ['import { test } from "node:test"; test("x", { only: true }, () => {});', /option "only" is not mapped/],
  "options written elsewhere in the file": ['import { test } from "node:test"; const options = { concurrency: 1 }; test("x", options, () => {});', /option "concurrency"/],
  "a hook's context": ['import { beforeEach } from "node:test"; beforeEach((t) => { t.mock.method(console, "log"); });', /hands `a hook` no/],
  "a hook's context, on `test`": ['import { test } from "node:test"; test.after(({ mock }) => {});', /hands `a hook` no/],
  "a suite's context": ['import { describe } from "node:test"; describe("d", (s) => {});', /hands `describe` no/],
  "any `describe` option": ['import { describe } from "node:test"; describe("x", { skip: true }, () => {});', /`describe\(\)` option "skip"/],
};

for (const [what, [code, message]] of Object.entries(REFUSED)) {
  test(`refused: ${what}`, { skip }, async () => {
    const found = await refusals(code);
    assert.equal(found.length, 1, found.join("; "));
    assert.match(found[0], message);
  });
}

const ACCEPTED = `import { after, mock, test, describe, type TestContext } from "node:test";
after(() => {});
const spy = mock.fn();
mock.method(console, "log");
describe("d", () => {});
test.skip("s", () => {});
test("x", { skip: false, timeout: 1 }, (t) => { t.skip("why"); t.diagnostic(t.name); t.signal; spy.mock.callCount(); });
test("y", ({ skip }) => skip());
`;

test("accepted: what the shim maps", { skip }, async () => {
  assert.deepEqual(await refusals(ACCEPTED), []);
});

test("accepted: a file that does not import `node:test`", { skip }, async () => {
  assert.deepEqual(await refusals('import { test } from "vitest"; test("x", (t) => t.mock);'), []);
});

/** A shim with one context member more than today's, to show that the rule follows the shim and holds no list. */
const STAND_IN = `
export const MAPPED_TEST_OPTIONS = ["skip"];
export const mock = { fn() {} };
export const adapt = (register) => (name, fn) => register(name, (ctx) => fn({ name, extra() {} }));
export const run = () => { throw new Error("no"); };
const test = () => {};
export { test };
export default test;
`;

async function inStandIn(source: string, work: (path: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "control-check-shim-"));
  try {
    write(dir, { "shim.mjs": source });
    await work(join(dir, "shim.mjs"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the rule follows the shim: a newer one with one more context member accepts it", { skip }, async () => {
  const code = 'import { test } from "node:test"; test("x", (t) => t.extra());';
  assert.equal((await refusals(code)).length, 1);
  await inStandIn(STAND_IN, async (path) => assert.deepEqual(await refusals(code, await probeShim(path)), []));
});

test("a shim that cannot be read is an error, never a rule that passes everything", async () => {
  await assert.rejects(probeShim(join(core, "no-such-shim.mjs")), /cannot read the node:test shim/);
});

test("a shim with nothing to read in one of its four places is an error", { skip }, async () => {
  const empty = [
    STAND_IN.replace("export default test;", "export default 1;"),
    STAND_IN.replace('["skip"]', "[]"),
    STAND_IN.replace("mock = { fn() {} }", "mock = {}"),
    STAND_IN.replace("fn({ name, extra() {} })", "fn({})"),
    STAND_IN.replace("register(name, (ctx) => fn({ name, extra() {} }))", "undefined"),
  ];
  for (const source of empty) {
    assert.notEqual(source, STAND_IN, "positive control: the stand-in was altered");
    await inStandIn(source, async (path) => assert.rejects(probeShim(path), /cannot read the node:test shim.*(is empty|no context)/));
  }
});

test("reading the shim leaves `globalThis.test` as it was", async () => {
  const globals = globalThis as { test?: unknown };
  const before = globals.test;
  await inStandIn(STAND_IN, async (path) => { await probeShim(path); });
  assert.equal(globals.test, before);
});
