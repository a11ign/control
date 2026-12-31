/**
 * THE PROGRAM AND THE PLAYS ARE OF ONE COMMIT, THE CONTROL MACHINE'S (A11-1154). The command reads the pins, the protocol number and the plays' variables
 * from its own tree, so an old copy that only started newer plays would put a box back on old pins. When the control machine is on another commit, the
 * same command is run from a temporary worktree of that commit. Each play asks again, so the second play of a command goes on from the new commit when
 * `control` has moved. This is safe: a play takes nothing from the one before it but what is on the box and the control machine.
 *
 * The child is held to its commit by `--plane-at`. When the control machine has moved in a file a play reads, it gives back what it took and exits
 * `MOVED_ON_STATUS`, and it is run again from the newer commit.
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gitIn, type Git } from "../checkout-follow/git.ts";
import { installInto } from "../checkout-follow/packages.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { STOP_STATUS, hearSignals, onStopSignal, type StopSignal } from "../fleet-deploy-runs/stop.ts";
import { MOVED_ON_STATUS } from "../fleet-play-unit.ts";
import { flagValue } from "../worker-fleet-carried.ts";
import { chooseCommit, readFacts } from "./choose.ts";

export const PLANE_AT_FLAG = "--plane-at=";
/** Set for the child, to the commit it runs from: that tree has nothing of its own, even when the control machine is on a branch being tried. */
export const PLANE_TREE_ENV = "A11Y_PLANE_TREE";
/** Set by a command whose other plays run from this tree (`fleet:patch`): its deploy of named boxes must not run from another commit than they do. */
export const OWN_TREE_ENV = "A11Y_OWN_TREE";
/** A commit that does not hold this file is from before the child could be held to it. */
const THIS_FILE = "src/plane-commit/run-at.ts";
/** As long as the second play of a command waits for the checkout. */
export const MOVED_ON_LIMIT_MS = 10 * 60_000;

export type PlaneDeps = {
  /** This command's tree. */
  root: string;
  remote: (command: string, options?: { capture?: boolean }) => unknown;
  say: (line: string) => void;
  env: Record<string, string | undefined>;
  now: () => number;
  /** Only a test hands one over, so that nothing is fetched from a registry. */
  install: typeof installInto;
};

export const planeDeps = (remote: PlaneDeps["remote"]): PlaneDeps => ({
  root: fileURLToPath(new URL("../../", import.meta.url)), remote, env: process.env, now: Date.now, install: installInto,
  say: (line) => process.stderr.write(line),
});

/** `here`: go on in this process, with `args`, held to `planeAt` when there is one. `ran`: the command has been run or refused. */
export type OnPlane = { kind: "here"; args: string[]; planeAt?: string } | { kind: "ran"; status: number };

export type Command = {
  /** The module run, from the tree's root. */
  entry: string; args: string[];
  /** Whether a child that found the control machine moved on is run again: one play is, a command of two plays is not. */
  again: boolean;
};

const short = (sha: string): string => sha.slice(0, 12);
const headOf = (git: Git): string => git.read("rev-parse", "HEAD").trim();

const refused = (say: PlaneDeps["say"], message: string): OnPlane => {
  say(`${message}\n`);
  return { kind: "ran", status: 2 };
};

/** A child run: this tree must be on the commit its parent chose. */
function heldTo(planeAt: string, args: string[], { root, say }: PlaneDeps): OnPlane {
  const head = headOf(gitIn(root));
  return head === planeAt ? { kind: "here", args: args.filter((arg) => !arg.startsWith(PLANE_AT_FLAG)), planeAt }
    : refused(say, `REFUSING: ${PLANE_AT_FLAG}${short(planeAt)}, and this tree is on ${short(head)}. The flag is this command's own.`);
}

export async function onPlaneCommit(command: Command, deps: PlaneDeps): Promise<OnPlane> {
  const { args } = command;
  const planeAt = flagValue(args, "plane-at");
  if (planeAt !== undefined) return heldTo(planeAt, args, deps);
  const git = gitIn(deps.root);
  // Not a git checkout: the usual route says what it cannot read.
  if (!git.succeeds("rev-parse", "--verify", "--quiet", "HEAD")) return { kind: "here", args };
  if (deps.env[PLANE_TREE_ENV] !== headOf(git)) {
    let choice;
    try {
      choice = chooseCommit(readFacts(git, flagValue(args, "ref") ?? "HEAD"));
    } catch (cause) {
      return refused(deps.say, `REFUSING: this copy of control could not be compared with origin: ${(cause as Error).message}`);
    }
    if (choice.kind === "refused") return refused(deps.say, choice.message);
    if (choice.kind === "this-copy") return { kind: "here", args };
  }
  return runFromControlMachine(command, git, deps);
}

/** The control machine's commit, fetched here. Throws, naming it, when it cannot be read or origin does not have it. */
function controlCommit(git: Git, { remote }: PlaneDeps): string {
  const commit = String(remote(`cd ${CONTROL_PLANE_CHECKOUT_PATH} && git rev-parse HEAD`, { capture: true })).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`the control machine did not say which commit it is on: ${JSON.stringify(commit)}`);
  const held = () => git.succeeds("cat-file", "-e", `${commit}^{commit}`);
  if (!held()) git.succeeds("fetch", "--quiet", "origin", commit);
  if (!held()) throw new Error(`the control machine is on ${short(commit)}, which cannot be fetched from origin`);
  return commit;
}

function announce(commit: string, git: Git, { say }: PlaneDeps): void {
  say(`  running the program and the plays of control ${short(commit)}, the commit the control machine is on.\n`);
  if (!git.succeeds("merge-base", "--is-ancestor", commit, "origin/main")) say(`  WARNING: ${short(commit)} is not on main: somebody has put the control machine on another commit.\n`);
}

async function runFromControlMachine({ entry, args, again }: Command, git: Git, deps: PlaneDeps): Promise<OnPlane> {
  const stop = new AbortController();
  const dispose = onStopSignal((signal) => stop.abort(signal));
  const until = deps.now() + MOVED_ON_LIMIT_MS;
  const stopped = (): OnPlane => ({ kind: "ran", status: STOP_STATUS[stop.signal.reason as StopSignal] });
  try {
    for (;;) {
      const commit = controlCommit(git, deps);
      if (!git.succeeds("cat-file", "-e", `${commit}:${THIS_FILE}`)) return { kind: "here", args };
      announce(commit, git, deps);
      await hearSignals();
      if (stop.signal.aborted) return stopped();
      const status = await runAt({ commit, entry, args }, git, deps, stop.signal);
      if (stop.signal.aborted) return stopped();
      if (status !== MOVED_ON_STATUS || !again) return { kind: "ran", status };
      if (deps.now() >= until) {
        deps.say(`REFUSING: the control machine moved on at every try for ${MOVED_ON_LIMIT_MS / 60_000} minutes. Run the command again.\n`);
        return { kind: "ran", status };
      }
      deps.say("  control moved on the control machine before the play started: trying again from the new commit.\n");
    }
  } catch (cause) {
    return refused(deps.say, `REFUSING: ${(cause as Error).message}. Nothing was started.`);
  } finally {
    dispose();
  }
}

/** A relative pin file is the caller's, and the child's working directory is another. */
const absolutePin = (arg: string): string => arg.startsWith("--own-nvda-pin=") ? `--own-nvda-pin=${resolve(arg.slice("--own-nvda-pin=".length))}` : arg;

type Run = { commit: string; entry: string; args: string[] };

/** The command from a tree of `commit`: this one when it is on it, else a worktree that is removed afterwards. */
async function runAt({ commit, entry, args }: Run, git: Git, deps: PlaneDeps, stopped: AbortSignal): Promise<number> {
  const child = (tree: string) => runNode(join(tree, entry), [...args.map(absolutePin), `${PLANE_AT_FLAG}${commit}`],
    { cwd: tree, env: { ...deps.env, [PLANE_TREE_ENV]: commit } }, stopped);
  if (headOf(git) === commit) return child(deps.root);
  // Resolved: a program's entry guard compares its own real path with the one it was started by.
  const made = realpathSync(mkdtempSync(join(tmpdir(), "a11y-plane-")));
  const tree = join(made, "control");
  try {
    git.read("worktree", "add", "--quiet", "--detach", tree, commit);
    furnish(tree, commit, git, deps);
    return await child(tree);
  } finally {
    // Also the record git keeps of a worktree it could not remove.
    git.succeeds("worktree", "remove", "--force", tree);
    rmSync(made, { recursive: true, force: true });
    git.succeeds("worktree", "prune");
  }
}

/** The packages, and the inventory a copy may hold that git does not. */
function furnish(tree: string, commit: string, git: Git, { root, install }: PlaneDeps): void {
  const modules = join(root, "node_modules");
  const lock = join(root, "pnpm-lock.yaml");
  const same = existsSync(modules) && existsSync(lock) && readFileSync(lock, "utf8") === readFileSync(join(tree, "pnpm-lock.yaml"), "utf8");
  if (same) symlinkSync(modules, join(tree, "node_modules"));
  else install(tree, git, commit);
  const inventory = join(root, "ansible", "inventory.yml");
  if (existsSync(inventory)) copyFileSync(inventory, join(tree, "ansible", "inventory.yml"));
}

/** Input, output and exit status pass through. A signal is passed on and the child waited for, so that the worktree outlives it. */
function runNode(script: string, args: string[], options: { cwd: string; env: Record<string, string | undefined> }, stopped: AbortSignal): Promise<number> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script, ...args], { ...options, stdio: "inherit" });
    const pass = () => { child.kill(stopped.reason as StopSignal); };
    stopped.addEventListener("abort", pass, { once: true });
    const ended = (status: number | null) => {
      stopped.removeEventListener("abort", pass);
      done(status ?? 255);
    };
    child.on("error", () => ended(null));
    child.on("close", ended);
  });
}
