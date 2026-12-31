/**
 * A11-1154: which commit a play runs from. Real git repositories, with a stand-in for the program that says which commit's ran.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { chooseCommit, ownChanges } from "./choose.ts";
import { MOVED_ON_LIMIT_MS } from "./run-at.ts";
import { planeSandbox, type PlaneSandbox } from "./plane.fixture.ts";

const DEPLOY = ["--playbook=deploy.yml", "--limit=a11y-worker-6"];

async function inPlane(body: (plane: PlaneSandbox) => Promise<void>): Promise<void> {
  const plane = planeSandbox();
  try { await body(plane); } finally { plane.dispose(); }
}

const commitHere = (plane: PlaneSandbox): string => {
  plane.commit(plane.worker, { "notes.md": "mine\n" });
  return plane.git(plane.worker, "rev-parse", "HEAD");
};

test("A11-1154: a copy with no change of its own takes the control machine's commit; own commits go as before; uncommitted changes refuse", () => {
  assert.deepEqual(chooseCommit({ dirty: [], ownCommits: false }), { kind: "control-machine" });
  assert.deepEqual(chooseCommit({ dirty: [], ownCommits: true }), { kind: "this-copy" });
  for (const ownCommits of [false, true]) {
    const refused = chooseCommit({ dirty: ["src/x.ts"], ownCommits });
    assert.equal(refused.kind, "refused");
    assert.match((refused as { message: string }).message, /not committed[\s\S]*src\/x\.ts/);
  }
});

test("A11-1154: a tracked change counts wherever it is, an untracked file only under src/ or ansible/, and never the inventory", () => {
  const status = [" M docs/a.md", "?? runs/x.json", "?? src/new.ts", "?? ansible/new.yml", "?? ansible/inventory.yml", "A  deploy-pins.json", "?? notes.txt"].join("\0") + "\0";
  assert.deepEqual(ownChanges(status), ["docs/a.md", "src/new.ts", "ansible/new.yml", "deploy-pins.json"]);
});

test("A11-1154: a branch that was never pushed and holds no commit of its own runs the control machine's commit", () => inPlane(async (plane) => {
  plane.git(plane.worker, "switch", "--quiet", "-c", "admin/a11-1139-not-on-origin");
  assert.deepEqual(await plane.on(DEPLOY), { kind: "ran", status: 0 });
  assert.deepEqual(plane.runs().map((run) => [run.version, run.planeAt, run.args]), [["A", plane.first, [...DEPLOY, `--plane-at=${plane.first}`]]]);
  assert.equal(plane.runs()[0]!.tree, plane.worker, "on the same commit the copy runs it, and no worktree is made");
  assert.match(plane.said(), new RegExp(`control ${plane.first.slice(0, 12)}, the commit the control machine is on`));
  assert.doesNotMatch(plane.said(), /WARNING/, "a commit of main is run without one");
}));

test("A11-1154: --ref=main with an old local main runs the control machine's commit", () => inPlane(async (plane) => {
  const merged = plane.merge("B");
  assert.deepEqual(await plane.on([...DEPLOY, "--ref=main"]), { kind: "ran", status: 0 });
  assert.deepEqual(plane.runs().map((run) => [run.version, run.planeAt]), [["B", merged]]);
}));

test("A11-1154: a copy with commits of its own is left to the usual route, which refuses one origin does not have", () => inPlane(async (plane) => {
  commitHere(plane);
  plane.merge("B");
  assert.deepEqual(await plane.on(DEPLOY), { kind: "here", args: DEPLOY });
  assert.deepEqual(plane.runs(), []);
}));

test("A11-1154: a changed tracked file, or a new one under ansible/, refuses; an untracked runs/ does not", () => inPlane(async (plane) => {
  plane.write("ansible/own-nvda.yml", "mine\n");
  assert.deepEqual(await plane.on(DEPLOY), { kind: "ran", status: 2 });
  assert.match(plane.said(), /ansible\/own-nvda\.yml/);
  plane.git(plane.worker, "checkout", "--quiet", "--", "ansible");
  plane.write("ansible/new.yml", "new\n");
  assert.deepEqual(await plane.on(DEPLOY), { kind: "ran", status: 2 });
  assert.match(plane.said(), /ansible\/new\.yml/);
  assert.deepEqual(plane.runs(), []);
  rmSync(join(plane.worker, "ansible/new.yml"));
  mkdirSync(join(plane.worker, "runs"));
  plane.write("runs/x.json", "{}");
  assert.deepEqual(await plane.on(DEPLOY), { kind: "ran", status: 0 });
}));

test("A11-1154: a child is held to the commit it was given, and refuses another", () => inPlane(async (plane) => {
  assert.deepEqual(await plane.on([...DEPLOY, `--plane-at=${plane.first}`]), { kind: "here", args: DEPLOY, planeAt: plane.first });
  assert.deepEqual(await plane.on([...DEPLOY, `--plane-at=${"0".repeat(40)}`]), { kind: "ran", status: 2 });
}));

test("A11-1154: a commit from before the flag takes the usual route", () => inPlane(async (plane) => {
  rmSync(join(plane.origin, "src/plane-commit/run-at.ts"));
  plane.commit(plane.origin, {});
  plane.follow();
  assert.deepEqual(await plane.on(DEPLOY), { kind: "here", args: DEPLOY });
  assert.deepEqual(plane.runs(), []);
}));

test("A11-1154: a control machine on a commit that is not on main is run, with a warning; its own tree counts as unchanged", () => inPlane(async (plane) => {
  plane.git(plane.origin, "switch", "--quiet", "-c", "trial-of-a-play");
  const branch = plane.publish("T");
  plane.git(plane.origin, "switch", "--quiet", "main");
  plane.git(plane.checkout, "fetch", "--quiet", "origin");
  plane.git(plane.checkout, "checkout", "--quiet", branch);
  assert.deepEqual(await plane.on(DEPLOY), { kind: "ran", status: 0 });
  assert.match(plane.said(), /WARNING: \w+ is not on main/);
  assert.deepEqual(plane.runs().map((run) => run.version), ["T"]);
  // The next play of a command is run from that tree: it has nothing of its own, although its commit is not on main.
  plane.git(plane.worker, "checkout", "--quiet", "--detach", branch);
  assert.deepEqual(await plane.on(DEPLOY, { deps: { env: { ...plane.env, A11Y_PLANE_TREE: branch } } }), { kind: "ran", status: 0 });
}));

test("A11-1154: a commit that origin does not have is refused by name", () => inPlane(async (plane) => {
  plane.commit(plane.checkout, { "local.md": "x\n" });
  const local = plane.head();
  assert.deepEqual(await plane.on(DEPLOY), { kind: "ran", status: 2 });
  assert.match(plane.said(), new RegExp(`${local.slice(0, 12)}, which cannot be fetched from origin`));
}));

/** The child finds the control machine moved on (72) for the first `times` runs, a minute of the clock apiece. */
function movingOn(plane: PlaneSandbox, times: number) {
  let tries = 0;
  let clock = 0;
  const remote: typeof plane.deps.remote = (command, options) => {
    tries += 1;
    plane.env.STAND_IN_STATUS = tries <= times ? "72" : "0";
    clock += MOVED_ON_LIMIT_MS / 3;
    return plane.deps.remote(command, options);
  };
  return { deps: { remote, now: () => clock }, tries: () => tries };
}

test("A11-1154: a play that was not started for a move is run again from the control machine's commit, for ten minutes", () => inPlane(async (plane) => {
  const once = movingOn(plane, 1);
  assert.deepEqual(await plane.on(DEPLOY, { deps: once.deps }), { kind: "ran", status: 0 });
  assert.equal(once.tries(), 2);
  assert.match(plane.said(), /trying again from the new commit/);
  const always = movingOn(plane, 99);
  assert.deepEqual(await plane.on(DEPLOY, { deps: always.deps }), { kind: "ran", status: 72 });
  assert.equal(always.tries(), 3);
  assert.match(plane.said(), /REFUSING: the control machine moved on at every try for 10 minutes/);
}));

test("A11-1154: a command of two plays is not run again as a whole", () => inPlane(async (plane) => {
  const moving = movingOn(plane, 99);
  assert.deepEqual(await plane.on(DEPLOY, { again: false, deps: moving.deps }), { kind: "ran", status: 72 });
  assert.equal(moving.tries(), 1);
}));

test("A11-1154: the child has the copy's packages when the lockfiles are equal, else they are installed; a relative pin file is made absolute", () => inPlane(async (plane) => {
  plane.write("node_modules/held", "x");
  const installed: string[] = [];
  const install = (_tree: string, _git: unknown, commit: string) => { installed.push(commit); };
  plane.merge("B");
  // Relative to this process, and outside the worktree the child runs in: only an absolute path reaches it.
  const pin = join(plane.root, "pin.json");
  writeFileSync(pin, JSON.stringify({ runId: "51" }));
  assert.deepEqual(await plane.on([...DEPLOY, `--own-nvda-pin=${relative(process.cwd(), pin)}`], { deps: { install } }), { kind: "ran", status: 0 });
  assert.deepEqual(installed, []);
  assert.deepEqual(plane.runs()[0]!.pin, { runId: "51" });
  assert.ok(plane.runs()[0]!.args.includes(`--own-nvda-pin=${pin}`), plane.runs()[0]!.args.join(" "));
  const merged = plane.merge("C", { "pnpm-lock.yaml": "other\n" });
  assert.deepEqual(await plane.on(DEPLOY, { deps: { install } }), { kind: "ran", status: 0 });
  assert.deepEqual(installed, [merged]);
}));

test("A11-1154: the worktree's program is started by its real path, also where the temporary folder is a link", () => inPlane(async (plane) => {
  plane.merge("B");
  mkdirSync(join(plane.root, "real-tmp"));
  symlinkSync(join(plane.root, "real-tmp"), join(plane.root, "linked-tmp"));
  const before = process.env.TMPDIR;
  process.env.TMPDIR = join(plane.root, "linked-tmp");
  try {
    assert.deepEqual(await plane.on(DEPLOY), { kind: "ran", status: 0 });
  } finally {
    if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before;
  }
  const ran = plane.runs()[0]!;
  assert.ok(ran.entry.startsWith(ran.tree), `${ran.entry} is not under ${ran.tree}`);
}));

test("A11-1154: a tree that is no git checkout takes the usual route", () => inPlane(async (plane) => {
  const bare = join(plane.root, "bare");
  mkdirSync(bare);
  assert.deepEqual(await plane.on(DEPLOY, { deps: { root: bare } }), { kind: "here", args: DEPLOY });
}));

test("A11-1154: a new file under ansible/ counts also where git is set to hide untracked files", () => inPlane(async (plane) => {
  plane.git(plane.worker, "config", "status.showUntrackedFiles", "no");
  plane.write("ansible/new.yml", "new\n");
  assert.deepEqual(await plane.on(DEPLOY), { kind: "ran", status: 2 });
}));

test("A11-1154: a copy without packages has them installed for the worktree", () => inPlane(async (plane) => {
  rmSync(join(plane.worker, "node_modules"), { recursive: true });
  const installed: string[] = [];
  const merged = plane.merge("B");
  await plane.on(DEPLOY, { deps: { install: (_tree, _git, commit) => { installed.push(commit); } } });
  assert.deepEqual(installed, [merged]);
}));

test("A11-1154: a signal heard while the control machine is asked starts no play", () => inPlane(async (plane) => {
  const remote: typeof plane.deps.remote = (command, options) => {
    process.emit("SIGINT", "SIGINT");
    return plane.deps.remote(command, options);
  };
  assert.deepEqual(await plane.on(DEPLOY, { deps: { remote } }), { kind: "ran", status: 130 });
  assert.deepEqual(plane.runs(), []);
}));

test("A11-1154: a signal is passed to the play, and the worktree is removed", () => inPlane(async (plane) => {
  plane.merge("B");
  const up = join(plane.root, "up");
  plane.env.STAND_IN_WAITS = up;
  const running = plane.on(DEPLOY);
  for (let look = 0; !existsSync(up) || readFileSync(up, "utf8") === ""; look += 1) {
    assert.ok(look < 400, `the play never started: ${plane.said()}`);
    await new Promise((done) => setTimeout(done, 50));
  }
  process.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(await running, { kind: "ran", status: 143 });
  assert.equal(plane.worktrees(), 1);
}));
