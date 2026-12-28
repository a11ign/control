/** Preparing the core, with a stand-in core and stand-in layers in a temporary folder. `pnpm` is stood in; git is real. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { coreRef, keptFolder, keptRoot, LAID, prepareCore } from "./core.ts";
import { type Exec, exec } from "./exec.ts";
import { git, inTmp, repository, write } from "./fixtures.ts";

interface World {
  checkout: string;
  cacheRoot: string;
  installs: number;
  /** How many of the next installs are interrupted. */
  failures: number;
  prepare: () => string;
  commitToCore: () => string;
  pin: (ref: string) => void;
}

const workflow = (ref: string): string => `env:\n  CORE_REF: ${ref}\n`;

/** A process that is alive and is not this one: rstest refuses a test's signal to its own. */
function withLiveProcess(work: (pid: string) => void): void {
  const sleeper = spawn("sleep", ["60"], { stdio: "ignore" });
  try {
    work(String(sleeper.pid));
  } finally {
    sleeper.kill();
  }
}

function world(root: string): World {
  const remote = join(root, "remote-core");
  const ref = repository(remote, { "package.json": "{}\n", ".gitignore": "/packages/control\n", "packages/control/old.ts": "tracked in the core\n" });
  const layer = join(root, "layer");
  repository(layer, { "src/layer.ts": "one\n" });
  git(layer, "tag", "v1.0.0");
  git(layer, "tag", "lab-1");
  const checkout = join(root, "checkout");
  repository(checkout, {
    ".gitignore": "src/ignored.ts\n",
    ".github/workflows/ci.yml": workflow(ref),
    "package.json": JSON.stringify({ name: "@a11ign/control", version: "1", exports: {}, dependencies: {}, scripts: {}, devDependencies: {}, packageManager: "pnpm@1", engines: {} }),
    "deploy-pins.json": JSON.stringify({ layers: { one: { remote: layer, version: "1.0.0", path: "packages/one" } }, lab: { remote: layer, tag: "lab-1", path: "packages/lab" } }),
    "src/a.ts": "a\n", "ansible/play.yml": "- hosts: all\n", "layers.json": "{}\n", "pnpm-lock.yaml": "lock\n", "CLAUDE.md": "c\n", "README.md": "r\n",
    "grafana/dash.json": "{}\n", "scripts/not-laid.ts": "n\n",
  });
  const state: World = {
    checkout,
    cacheRoot: join(root, "cache"),
    installs: 0,
    failures: 0,
    prepare: () => {
      const core = prepareCore({ checkout, cacheRoot: state.cacheRoot, remote, run: standIn });
      core.release();
      return core.dir;
    },
    commitToCore: () => {
      git(remote, "commit", "--quiet", "--allow-empty", "-m", "next");
      return git(remote, "rev-parse", "HEAD").trim();
    },
    pin: (next) => write(checkout, { ".github/workflows/ci.yml": workflow(next) }),
  };
  const standIn: Exec = (command, cwd, options) => {
    if (command[0] !== "pnpm") return exec(command, cwd, options);
    assert.deepEqual(command, ["pnpm", "install", "--frozen-lockfile"]);
    state.installs += 1;
    // The core's `prepare` lays a11ign/control itself, so a lay made before the install would be overwritten (a11ign/a11ign#3506).
    write(cwd, { "packages/control/from-prepare.ts": "the core's own\n" });
    if (state.failures === 0) return { ok: true, output: "" };
    state.failures -= 1;
    return { ok: false, output: "interrupted" };
  };
  return state;
}

const laidFiles = (core: string): string[] =>
  (readdirSync(join(core, "packages/control"), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(join(core, "packages/control").length + 1)).sort();

test("the core is laid with the root's files and the working tree's, never an ignored one or this repository's scripts", () => inTmp((root) => {
  const there = world(root);
  write(there.checkout, { "src/untracked.ts": "u\n", "src/ignored.ts": "i\n" });
  rmSync(join(there.checkout, "scripts/not-laid.ts"));
  const core = there.prepare();
  assert.deepEqual(LAID, ["src", "ansible", "layers.json", "deploy-pins.json", "pnpm-lock.yaml", "CLAUDE.md", "README.md", "grafana"]);
  assert.deepEqual(laidFiles(core),
    ["CLAUDE.md", "README.md", "ansible/play.yml", "deploy-pins.json", "grafana/dash.json", "layers.json", "package.json", "pnpm-lock.yaml", "src/a.ts", "src/untracked.ts"]);
  assert.deepEqual(JSON.parse(readFileSync(join(core, "packages/control/package.json"), "utf8")), { name: "@a11ign/control", exports: {}, dependencies: {} });
  assert.match(readFileSync(join(core, "tsconfig.control.json"), "utf8"), /packages\/control\/src\/\*\*\/\*\.ts/);
  assert.match(readFileSync(join(core, "eslint.control.config.js"), "utf8"), /node-test-rule\.ts/);
  const indexed = git(core, "ls-files", "packages/control").split("\n");
  assert.ok(indexed.includes("packages/control/src/untracked.ts"), "the index says what is on disk");
  assert.ok(!indexed.includes("packages/control/old.ts"), "and no longer what the core tracked");
  assert.equal(readFileSync(join(core, "packages/one/src/layer.ts"), "utf8"), "one\n");
  assert.ok(existsSync(join(core, "packages/lab/src/layer.ts")));
}));

test("a second run keeps the core and lays the package again", () => inTmp((root) => {
  const there = world(root);
  const core = there.prepare();
  writeFileSync(join(core, "packages/one/kept"), "not cloned again");
  write(there.checkout, { "src/a.ts": "edited\n" });
  there.prepare();
  assert.equal(there.installs, 1);
  assert.equal(readFileSync(join(core, "packages/control/src/a.ts"), "utf8"), "edited\n");
  assert.ok(existsSync(join(core, "packages/one/kept")));
}));

test("a changed pin installs the core again, and a changed layer tag clones that layer again", () => inTmp((root) => {
  const there = world(root);
  const core = there.prepare();
  there.pin(there.commitToCore());
  there.prepare();
  assert.equal(there.installs, 2);
  const layer = join(root, "layer");
  git(layer, "commit", "--quiet", "--allow-empty", "-m", "two");
  write(layer, { "src/layer.ts": "two\n" });
  git(layer, "commit", "--quiet", "-am", "two");
  git(layer, "tag", "v2.0.0");
  const pins = JSON.parse(readFileSync(join(there.checkout, "deploy-pins.json"), "utf8"));
  pins.layers.one.version = "2.0.0";
  write(there.checkout, { "deploy-pins.json": JSON.stringify(pins) });
  there.prepare();
  assert.equal(readFileSync(join(core, "packages/one/src/layer.ts"), "utf8"), "two\n");
}));

test("an interrupted install is named, and redone by the next run", () => inTmp((root) => {
  const there = world(root);
  there.failures = 1;
  assert.throws(there.prepare, /preparing the core failed at "fetch and install the core": .*interrupted/s);
  there.prepare();
  assert.equal(there.installs, 2);
}));

test("a layer the pins no longer name at that path is removed from the kept core", () => inTmp((root) => {
  const there = world(root);
  const core = there.prepare();
  const pins = JSON.parse(readFileSync(join(there.checkout, "deploy-pins.json"), "utf8"));
  pins.layers.one.path = "packages/moved";
  write(there.checkout, { "deploy-pins.json": JSON.stringify(pins) });
  there.prepare();
  assert.ok(!existsSync(join(core, "packages/one")));
  assert.ok(existsSync(join(core, "packages/moved/src/layer.ts")));
  assert.ok(existsSync(join(core, "packages/lab/src/layer.ts")));
}));

test("a laid entry the checkout does not hold is an error, as `cp` made it", () => inTmp((root) => {
  const there = world(root);
  rmSync(join(there.checkout, "grafana"), { recursive: true });
  assert.throws(there.prepare, /does not hold: grafana/);
}));

test("a layer path outside the core is refused", () => inTmp((root) => {
  const there = world(root);
  const pins = JSON.parse(readFileSync(join(there.checkout, "deploy-pins.json"), "utf8"));
  pins.lab.path = "../outside";
  write(there.checkout, { "deploy-pins.json": JSON.stringify(pins) });
  assert.throws(there.prepare, /outside the core: "\.\.\/outside"/);
}));

test("the folder of a checkout that is gone is removed, and a live one stays", () => inTmp((root) => {
  const there = world(root);
  write(join(there.cacheRoot, "gone"), { checkout: join(root, "no-such-checkout") });
  write(join(there.cacheRoot, "live"), { checkout: join(root, "layer") });
  withLiveProcess((pid) => {
    write(join(there.cacheRoot, "running"), { checkout: join(root, "no-such-checkout"), lock: pid });
    there.prepare();
  });
  assert.deepEqual(readdirSync(there.cacheRoot).filter((name) => ["gone", "live", "running"].includes(name)).sort(), ["live", "running"]);
}));

test("a second run in one checkout is refused while the first is alive, and a dead run's lock is taken over", () => inTmp((root) => {
  const there = world(root);
  there.prepare();
  const lockFile = join(keptFolder(there.cacheRoot, there.checkout), "lock");
  withLiveProcess((pid) => {
    writeFileSync(lockFile, pid);
    assert.throws(there.prepare, /another check of this checkout is running/);
    assert.equal(exec(["kill", "-0", pid], root).ok, true, "asking whether it is alive does not stop it");
  });
  writeFileSync(lockFile, "999999999");
  there.prepare();
  assert.ok(!existsSync(lockFile), "released");
}));

test("git is run for the folder it is given, whatever a hook's GIT_DIR says", () => inTmp((root) => {
  const checkout = join(root, "one");
  repository(checkout, { a: "a" });
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = join(root, "nowhere");
  try {
    assert.equal(exec(["git", "ls-files"], checkout).output.trim(), "a");
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }
}));

test("the kept folders are under the cache home, one for each checkout", () => inTmp((root) => {
  assert.equal(keptRoot({ XDG_CACHE_HOME: "/x" }), join("/x", "a11ign", "control-check"));
  assert.equal(keptRoot({}), join(homedir(), ".cache", "a11ign", "control-check"));
  write(root, { "one/a": "", "two/a": "" });
  const [one, two] = ["one", "two"].map((name) => keptFolder("/kept", join(root, name)));
  assert.match(one, /^\/kept\/[0-9a-f]{16}$/);
  assert.notEqual(one, two);
}));

test("a workflow with no full-sha pin is named as the fault", () => inTmp((root) => {
  write(root, { ".github/workflows/ci.yml": "env:\n  CORE_REF: main\n" });
  assert.throws(() => coreRef(root), /no `CORE_REF: <full commit sha>` line/);
}));

test("a program is given the variables asked for, and its output is kept unless it is streamed", () => inTmp((root) => {
  const script = [process.execPath, "-e", "process.stdout.write(process.env.ASKED ?? 'none')"];
  assert.equal(exec(script, root, { env: { ASKED: "yes" } }).output, "yes");
  assert.equal(exec(script, root).output, "none");
  assert.equal(exec([process.execPath, "-e", ""], root, { stream: true }).output, "");
}));
