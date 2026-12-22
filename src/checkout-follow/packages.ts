import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Git } from "./git.ts";

const LOCKFILE = "pnpm-lock.yaml";
/** What an install reads. The last two are taken when the commit has them. */
const INSTALL_INPUTS = ["package.json", LOCKFILE, ".npmrc", "pnpm-workspace.yaml"];
const INSTALL_TIMEOUT_MS = 5 * 60_000;

const markIn = (modules: string): string => join(modules, ".a11y-lockfile");

/** What `node_modules` is marked with when it was installed for `commit`: the SHA-256 of that commit's lockfile. */
export const lockfileMark = (git: Git, commit: string): string => createHash("sha256").update(git.read("show", `${commit}:${LOCKFILE}`)).digest("hex");

/** The mark of the packages the checkout holds, or null when nothing here installed them. */
export function installedMark(checkout: string): string | null {
  try { return readFileSync(markIn(join(checkout, "node_modules")), "utf8").trim(); } catch { return null; }
}

/** The folder for work in progress: inside `.git`, so on the checkout's own disk (a rename is one step) and out of `git status`. Only the lock's holder uses it. */
const stagingIn = (gitDir: string): string => join(gitDir, "a11y-follow-staging");

/** Hand `work` an empty staging folder, and remove it afterwards. A folder a killed run left behind is emptied first. */
export function withStaging<T>(gitDir: string, work: (staging: string) => T): T {
  const staging = stagingIn(gitDir);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging);
  try { return work(staging); } finally { rmSync(staging, { recursive: true, force: true }); }
}

/** Install `commit`'s production packages in `staging`, from its lockfile alone and running no install script, as `control-host-install.yml` does. Throws, with pnpm's words, when it fails. */
export function installInto(staging: string, git: Git, commit: string): void {
  const held = new Set(git.read("ls-tree", "--name-only", commit).split("\n"));
  for (const name of INSTALL_INPUTS) if (held.has(name)) writeFileSync(join(staging, name), git.read("show", `${commit}:${name}`));
  const install = spawnSync("corepack", ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts", "--prod"], {
    cwd: staging, encoding: "utf8", timeout: INSTALL_TIMEOUT_MS,
    // A system unit has no HOME, and corepack and pnpm keep their caches under it.
    env: { ...process.env, HOME: process.env.HOME ?? homedir(), COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" },
  });
  if (install.error || install.status !== 0) throw new Error(`pnpm install: ${install.error?.message ?? wordsOf(install)}`);
  const modules = join(staging, "node_modules");
  if (!existsSync(modules)) throw new Error("pnpm install said it succeeded and left no node_modules");
  writeFileSync(markIn(modules), `${lockfileMark(git, commit)}\n`);
}

/** pnpm prints its errors on stdout, as a line with `ERR_`; anything else it says last is the next best reason. */
function wordsOf({ stdout, stderr, status }: { stdout: string; stderr: string; status: number | null }): string {
  const lines = `${stdout}\n${stderr}`.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => line.includes("ERR_")) ?? lines.at(-1) ?? `exited ${status}`;
}

/** Put the staged packages in the checkout's place for them, by two renames. If the second fails the old packages are put back before it throws. */
export function swapPackages(checkout: string, staging: string, rename: typeof renameSync = renameSync): void {
  const live = join(checkout, "node_modules"), old = join(staging, "old_node_modules");
  const hadPackages = existsSync(live);
  if (hadPackages) rename(live, old);
  try { rename(join(staging, "node_modules"), live); } catch (error) {
    if (hadPackages) rename(old, live);
    throw error;
  }
}
