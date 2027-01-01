/**
 * A11-1094: the checkout on the control machine is never moved, or installed into, under a play that would read something else afterwards. The step runs
 * here as it is sent: real `sh`, `flock` and `git`, with a stand-in for the host's unit listing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkoutStepCommand, differMessage, parseCheckoutAnswer, PLAY_READ_PATHS, type CheckoutAnswer } from "./checkout-step.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { sandboxGitEnv } from "../git-safe-env.ts";
import { PLAYBOOKS } from "../fleet-playbook.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const NOW = 1_800_000_000_000;

type StepOptions = { mode?: "move" | "install" | "stay"; command?: string; layers?: { path: string; sha: string }[] };

/** The control machine's checkout on its first commit, with two later ones: one changes a file no play reads, one a playbook. */
function machine() {
  const root = mkdtempSync(join(tmpdir(), "checkout-step-"));
  const checkout = join(root, "checkout");
  const git = (...args: string[]) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8", env: sandboxGitEnv() }).trim();
  const commit = (path: string, text: string) => {
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    writeFileSync(join(checkout, path), text);
    git("add", path);
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", path);
    return git("rev-parse", "HEAD");
  };
  mkdirSync(checkout);
  git("init", "--quiet", ".");
  writeFileSync(join(checkout, ".gitignore"), "runs/\n");
  git("add", ".gitignore");
  const first = commit("ansible/deploy.yml", "one");
  const docs = commit("docs/x.md", "docs");
  const play = commit("ansible/deploy.yml", "two");
  git("checkout", "--quiet", "--detach", first);
  const unitsFile = join(root, "units");
  writeFileSync(unitsFile, "");
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "systemctl"), `#!/bin/sh\ncat '${unitsFile}'\n`);
  chmodSync(join(root, "bin", "systemctl"), 0o755);
  const env = { ...sandboxGitEnv(), PATH: `${join(root, "bin")}:${process.env.PATH}` };
  const at = (text: string) => text.replaceAll(CONTROL_PLANE_CHECKOUT_PATH, checkout);
  return {
    root, checkout, first, docs, play, head: () => git("rev-parse", "HEAD"),
    running: (units: string) => writeFileSync(unitsFile, units),
    claims: (...holders: string[]) => {
      mkdirSync(join(checkout, "runs"), { recursive: true });
      writeFileSync(join(checkout, "runs", "fleet-lock.json"),
        JSON.stringify({ claims: holders.map((holder) => ({ operation: "deploy.yml", holder, takenAt: NOW, expiresAt: NOW + 60_000 })) }));
    },
    /** The step as `holder`'s run sends it, to put the checkout on `expected`. */
    step: (holder: string, expected: string, { mode = "move", command = `git -C '${checkout}' checkout --quiet --detach ${expected}`, layers = [] }: StepOptions = {}): CheckoutAnswer => {
      const sent = checkoutStepCommand({ mode, command, expected, holder, now: NOW, layers });
      // The paths travel encoded, so they are pointed at this directory where they are encoded.
      const encoded = sent.split(" ").at(-1)!;
      const local = Buffer.from(at(Buffer.from(encoded, "base64").toString())).toString("base64");
      return parseCheckoutAnswer(execFileSync("sh", ["-c", at(sent.replace(encoded, local))], { encoding: "utf8", env }));
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

function onMachine(body: (m: ReturnType<typeof machine>) => void): void {
  const m = machine();
  try { body(m); } finally { m.dispose(); }
}

test("A11-1094: with no other play the checkout is moved as before", () => onMachine((m) => {
  m.claims("a");
  assert.deepEqual(m.step("a", m.play), { action: "moved", head: m.play });
  assert.equal(m.head(), m.play);
}));

test("A11-1094: beside a running play the same commit carries on, one that differs in no file a play reads is left, and one that does is refused", () => onMachine((m) => {
  m.running("a11y-fleet-deploy-x.service loaded active running\n");
  assert.deepEqual(m.step("b", m.first), { action: "same", head: m.first });
  assert.deepEqual(m.step("b", m.docs), { action: "kept", head: m.first });
  const refused = m.step("b", m.play);
  assert.deepEqual(refused, { action: "differ", head: m.first, plays: ["a11y-fleet-deploy-x.service"], files: ["ansible/deploy.yml"] });
  assert.equal(m.head(), m.first, "nothing was moved under the play");
  assert.match(differMessage(refused as Extract<CheckoutAnswer, { action: "differ" }>), /a11y-fleet-deploy-x\.service.*ansible\/deploy\.yml under it/);
}));

test("A11-1094: of two at the same moment, the one that has not started its play yet is still counted by the second", () => onMachine((m) => {
  m.claims("a", "b");
  assert.equal(m.step("a", m.first).action, "moved");
  assert.deepEqual(m.step("b", m.play), { action: "differ", head: m.first, plays: ["a"], files: ["ansible/deploy.yml"] });
  // `a` has ended, so its claim is gone and it no longer holds anything.
  m.claims("b");
  assert.equal(m.step("b", m.play).action, "moved");
}));

test("A11-1094: packages are installed only when nothing else reads the checkout", () => onMachine((m) => {
  const marker = join(m.root, "installed");
  m.running("a11y-fleet-patch.service loaded active running\n");
  assert.equal(m.step("a", m.first, { mode: "install", command: `touch '${marker}'` }).action, "differ");
  assert.equal(existsSync(marker), false);
  m.running("");
  assert.equal(m.step("a", m.first, { mode: "install", command: `touch '${marker}'` }).action, "installed");
  assert.equal(existsSync(marker), true);
}));

test("A11-1154: a run held to the plane's commit never moves the checkout: same, kept, or moved-on", () => onMachine((m) => {
  const stay = (expected: string) => m.step("a", expected, { mode: "stay", command: "exit 1" });
  assert.deepEqual(stay(m.first), { action: "same", head: m.first });
  assert.deepEqual(stay(m.docs), { action: "kept", head: m.first });
  assert.deepEqual(stay(m.play), { action: "moved-on", head: m.first, files: ["ansible/deploy.yml"] });
  assert.equal(m.head(), m.first);
}));

test("A11-1246: only a move records the commit it puts the checkout on", () => onMachine((m) => {
  const record = join(m.checkout, "runs", "checkout-deployed.json");
  m.step("a", m.first, { mode: "stay" });
  m.step("a", m.first, { mode: "install", command: "true" });
  assert.equal(existsSync(record), false);
  m.step("a", m.play);
  assert.deepEqual(JSON.parse(readFileSync(record, "utf8")), { commit: m.play });
}));

test("A11-1246: a deploy record that cannot be read stops the move, and is not written over", () => onMachine((m) => {
  const record = join(m.checkout, "runs", "checkout-deployed.json");
  mkdirSync(join(m.checkout, "runs"), { recursive: true });
  writeFileSync(record, "{");
  assert.throws(() => m.step("a", m.play));
  assert.equal(m.head(), m.first);
  assert.equal(readFileSync(record, "utf8"), "{");
}));

test("A11-1154: a run that moved on holds nothing against a later one, and one that stays is counted", () => onMachine((m) => {
  m.claims("a", "b");
  assert.equal(m.step("a", m.play, { mode: "stay" }).action, "moved-on");
  assert.equal(m.step("b", m.play).action, "moved");
  m.claims("c", "d");
  assert.equal(m.step("c", m.play, { mode: "stay" }).action, "same");
  assert.equal(m.step("d", m.first).action, "differ");
}));

// ---- the list of what a play reads ---------------------------------------------------------------------------

/** Every `src/` module that `file` imports, with all they import. */
function closure(files: string[]): Set<string> {
  const seen = new Set<string>();
  const walk = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(join(REPO, file), "utf8");
    for (const [, given] of source.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)"/gm)) {
      walk(relative(REPO, resolve(REPO, dirname(file), given!)));
    }
  };
  files.forEach(walk);
  return seen;
}

/** The text of `file` and of every file of `ansible/` it names, comments left out. */
function playText(playbooks: string[]): string {
  const files = readdirSync(join(REPO, "ansible"), { recursive: true }).map(String).filter((file) => /\.(yml|j2|sh|service|ps1)$/.test(file));
  const seen = new Set<string>();
  const walk = (file: string): string => {
    if (seen.has(file)) return "";
    seen.add(file);
    const text = readFileSync(join(REPO, "ansible", file), "utf8").replace(/^\s*#.*$/gm, "");
    const role = (name: string) => files.filter((other) => other.startsWith(`roles/${name}/tasks/`) || other.startsWith(`roles/${name}/defaults/`));
    const named = files.filter((other) => new RegExp(`(^|[\\s"'/])${other.split("/").at(-1)!.replaceAll(".", "\\.")}($|[\\s"'}])`, "m").test(text));
    const roles = [...text.matchAll(/(?:^\s*- (?:role:\s*)?|\bname:\s*)([a-z][\w-]*)\s*$/gm)].flatMap(([, name]) => role(name!));
    return [text, ...[...named, ...roles].map(walk)].join("\n");
  };
  return playbooks.map(walk).join("\n");
}

/**
 * `inventory-install.yml` runs this one on the machine that starts it, before the checkout is concerned.
 */
const NOT_READ_ON_THE_CONTROL_MACHINE = ["src/control-plane-fleet.ts"];

test("A11-1094: every module a playbook runs from the checkout, and all it imports, is on the list of what a play reads", () => {
  const run = [...new Set([...playText(PLAYBOOKS).matchAll(/src\/[\w./-]+\.ts/g)].map(([path]) => path))]
    .filter((path) => existsSync(join(REPO, path)) && !NOT_READ_ON_THE_CONTROL_MACHINE.includes(path));
  const needed = [...closure([...run, "src/fleet-leases/deploy-lease.ts"])].filter((path) => !NOT_READ_ON_THE_CONTROL_MACHINE.includes(path));
  assert.ok(run.length > 0, "the playbooks name modules, or this test reads nothing");
  assert.deepEqual(needed.filter((path) => !PLAY_READ_PATHS.includes(path)).sort(), []);
  assert.deepEqual(PLAY_READ_PATHS.filter((path) => !existsSync(join(REPO, path))), [], "and nothing on it is gone");
});

test("A11-1094: beside a running play a published layer, which has no directory here, does not differ; a layer that is a clone and is elsewhere does", () => onMachine((m) => {
  m.running("a11y-fleet-deploy-x.service loaded active running\n");
  const published = { path: "packages/nvda-worker", sha: "a".repeat(40) };
  assert.equal(m.step("b", m.first, { command: "true", layers: [published] }).action, "same");
  mkdirSync(join(m.checkout, "packages", "nvda-worker"), { recursive: true });
  assert.equal(m.step("b", m.first, { command: "true", layers: [published] }).action, "same", "a laid tree is not moved either");
  const git = (...args: string[]) => execFileSync("git", ["-C", join(m.checkout, "packages", "nvda-worker"), ...args], { env: sandboxGitEnv() });
  git("init", "--quiet", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", "layer");
  assert.deepEqual(m.step("b", m.first, { command: "true", layers: [published] }),
    { action: "differ", head: m.first, plays: ["a11y-fleet-deploy-x.service"], files: ["packages/nvda-worker"] });
}));

test("A11-1094: a play that claims nothing still counts for the next run in the time it takes to start", () => onMachine((m) => {
  assert.equal(m.step("sleeper", m.first).action, "moved");
  m.claims("b");
  assert.deepEqual(m.step("b", m.play), { action: "differ", head: m.first, plays: ["sleeper"], files: ["ansible/deploy.yml"] });
}));
