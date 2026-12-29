/**
 * WHAT THE TRIAL RELEASE MAKES OF THE BUILD (A11-1134), asked before anything is deployed. The release holds `dist/own-nvda-build.mjs`, the same checker
 * `ansible/tasks/ask-own-nvda.yml` runs on a box; here it runs on this machine, over the release unpacked from npm, and needs nothing installed.
 */
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { candidatePins } from "../fleet-jobs/trial-release.ts";
import { makeStage, resolvePublished, type GitRun } from "../layer-pins.ts";
import { sandboxGitEnv } from "../git-safe-env.ts";

export type Verdict = { accepted: boolean; found: string; needed: string };

/** The add-on's lines of a build's file list: what the play asks a box's release about. */
export const addOnLines = (fileList: string): string[] => fileList.split(/\r?\n/).filter((line) => line.includes("  userConfig/addons/nvdaSpeechStream/"));

/** The checker's answer for these lines, or null for a release from before it had one. */
export function askChecker(releaseDir: string, lines: string[]): Verdict | null {
  const checker = join(releaseDir, "dist/own-nvda-build.mjs");
  if (!existsSync(checker)) return null;
  const ran = spawnSync(process.execPath, [checker, "--list"], { input: lines.join("\n"), encoding: "utf8" });
  const answer = ran.stdout.trim().split("\n").at(-1);
  if (ran.status !== 0 || !answer) throw new Error(`the release's own-nvda-build.mjs gave no answer (exit ${ran.status}): ${ran.stderr.trim()}`);
  return JSON.parse(answer) as Verdict;
}

const git: GitRun = (args) => {
  const ran = spawnSync("git", args, { encoding: "utf8", env: sandboxGitEnv() });
  return { status: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "" };
};

/** Unpack the published release as a trial deploy does, and ask it. */
export function askRelease(version: string, lines: string[]): Verdict | null {
  const candidate = candidatePins({ version });
  if ("refusal" in candidate) throw new Error(candidate.refusal);
  const stage = makeStage();
  try {
    const resolved = resolvePublished({ pins: candidate.pins, into: stage, git });
    if ("refusal" in resolved) throw new Error(resolved.refusal);
    return askChecker(resolved.dirs["nvda-worker"]!, lines);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
