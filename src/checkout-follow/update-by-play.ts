import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { StepFailure, during } from "./failure.ts";
import { fetchMain, followablePosition } from "./git.ts";
import type { Git } from "./git.ts";
import { installInto, withStaging } from "./packages.ts";
import { runRecorded } from "./run-recorded.ts";
import type { Attempt, Copy, Outcome } from "./run-recorded.ts";

/** The jobs that are queued or running, or why that could not be read. */
export type JobsReading = { active: string[] } | { unreadable: string };

/** A copy that its own play moves: the play installs, restarts what runs from it, and reads that back. */
export type PlayedCopy = Copy & {
  readJobs: () => JobsReading;
  /** A play that undoes a failed install itself needs no proof first; one that does not is only run on a lockfile that has just installed. */
  proveInstall: boolean;
  /** A file name in `ansible/`. */
  play: string;
  playArgs: string[];
};

/** Above the job service's own 660 s stop limit, twice over. */
const PLAY_TIMEOUT_MS = 30 * 60_000;

/** Bring the copy to `main` by its play, when it is behind and no job is queued or running. Returns the exit code. */
export const updateByPlay = (copy: PlayedCopy): number => runRecorded(copy, (attempt) => update(copy, attempt));

function update(copy: PlayedCopy, { git, gitDir, previous, playStartsFrom }: Attempt): Outcome {
  fetchMain(git, { unlessWithinMs: 0 });
  const { head, target, relation } = followablePosition(git);
  // A play that failed or was killed may have moved the tree to `main` and gone no further. A tree that is ahead of `main` is a branch somebody put there since.
  const unfinishedFrom = head === target ? previous?.unfinishedPlayFrom ?? null : null;
  if (relation === "current" && unfinishedFrom === null) return { kind: "current", did: null };

  if (activeJobs(copy).length === 0 && copy.proveInstall) withStaging(gitDir, (staging) => during("install", () => installInto(staging, git, target)));
  // Asked again after the install, just before the play that restarts the service.
  const jobs = activeJobs(copy);
  if (jobs.length) return { kind: "waiting", reason: `a job is queued or running (${jobs.join(", ")})` };

  const from = unfinishedFrom ?? head;
  playStartsFrom(from);
  // Both plays act on what they see change: the service is restarted only when its tree moved, and the CLI goes back to the commit it was on. So a play that is
  // done over starts from where the first one did.
  if (from !== head) during("play", () => git.read("reset", "--keep", "--quiet", from));
  withStaging(gitDir, (staging) => during("play", () => runPlay(copy, { staging, git, commit: target })));
  if (!git.succeeds("merge-base", "--is-ancestor", target, "HEAD")) throw new StepFailure("play", `${copy.play} succeeded and ${copy.checkout} is still not on ${target}`);
  return { kind: "current", did: `moved ${from} to ${target} with ${copy.play}` };
}

function activeJobs(copy: PlayedCopy): string[] {
  const reading = during("jobs", copy.readJobs);
  if ("unreadable" in reading) throw new StepFailure("jobs", `whether a job is running could not be read: ${reading.unreadable}`);
  return reading.active;
}

/**
 * Run the play from a copy of `commit`'s own `ansible/`, laid in staging: Ansible reads task files as it reaches them, and both `/root/control` and the copy being
 * updated may move while it runs.
 */
function runPlay({ play, playArgs }: PlayedCopy, { staging, git, commit }: { staging: string; git: Git; commit: string }): void {
  const archive = join(staging, "ansible.tar");
  git.read("archive", "--format=tar", `--output=${archive}`, commit, "ansible");
  const laid = spawnSync("tar", ["-xf", archive, "-C", staging], { encoding: "utf8" });
  if (laid.status !== 0) throw new Error(`tar: ${laid.error?.message ?? laid.stderr}`);
  const run = spawnSync("ansible-playbook", [...playArgs, `ansible/${play}`], {
    cwd: staging, encoding: "utf8", timeout: PLAY_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ANSIBLE_CONFIG: join(staging, "ansible/ansible.cfg") },
  });
  process.stdout.write(run.stdout ?? "");
  process.stderr.write(run.stderr ?? "");
  if (run.error || run.status !== 0) throw new Error(`${play}: ${run.error?.message ?? fatalLineOf(run.stdout) ?? `ansible-playbook exited ${run.status}`}`);
}

/** Ansible's own words for the task that failed: from the last `fatal:` or `failed:` on. */
const fatalLineOf = (output: string): string | undefined => /^(?:fatal|failed): (?![\s\S]*^(?:fatal|failed): )[\s\S]*/m.exec(output)?.[0];
