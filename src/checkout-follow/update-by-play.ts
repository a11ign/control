import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { StepFailure, during, onBehalfOf } from "./failure.ts";
import { fetchMain, followablePosition } from "./git.ts";
import type { Git } from "./git.ts";
import { installInto, withStaging } from "./packages.ts";
import { runRecorded } from "./run-recorded.ts";
import type { Attempt, Copy, Outcome } from "./run-recorded.ts";
import type { FollowState } from "./state.ts";

/** The jobs that are queued or running, or why that could not be read. */
export type JobsReading = { active: string[] } | { unreadable: string };

/** A copy that its own play moves: the play installs, restarts what runs from it, and reads that back. */
export type PlayedCopy = Copy & {
  /**
   * Set for a copy whose play moves its one checkout in place: that play waits for a gap with no job, and is run again from the commit it started from. A copy without it
   * builds each version in a folder of its own and switches a link to it, so it waits for nothing.
   */
  readJobs?: () => JobsReading;
  /** A play that undoes a failed install itself needs no proof first; one that does not is only run on a lockfile that has just installed. */
  proveInstall?: boolean;
  /** A file name in `ansible/`. */
  play: string;
  playArgs: string[];
};

/** Above the job service's own 660 s stop limit, twice over. */
const PLAY_TIMEOUT_MS = 30 * 60_000;
/** A version whose play failed, with the link back on the one before, is tried again after this long. A new commit is tried at once. */
const RETRY_AFTER_MS = 60 * 60_000;

/** Bring the copy to `main` by its play, when it is behind (and, for a copy moved in place, no job is queued or running). Returns the exit code. */
export const updateByPlay = (copy: PlayedCopy): number => runRecorded(copy, (attempt) => update(copy, attempt));

function update(copy: PlayedCopy, { git, gitDir, previous, playStartsFrom }: Attempt): Outcome {
  fetchMain(git, { unlessWithinMs: 0 });
  const { head, target, relation } = followablePosition(git);
  // A play that failed or was killed may have moved the tree to `main` and gone no further. A tree that is ahead of `main` is a branch somebody put there since.
  const unfinishedFrom = head === target ? previous?.unfinishedPlayFrom ?? null : null;
  if (relation === "current" && unfinishedFrom === null) return { kind: "current", did: null };

  const { readJobs } = copy;
  const from = unfinishedFrom ?? head;
  const play = (): void => {
    withStaging(gitDir, (staging) => during("play", () => runPlay(copy, { staging, git, commit: target })));
    if (!git.succeeds("merge-base", "--is-ancestor", target, "HEAD")) throw new StepFailure("play", `${copy.play} succeeded and ${copy.checkout} is still not on ${target}`);
  };
  if (readJobs) {
    const prove = (): void => { if (copy.proveInstall) withStaging(gitDir, (staging) => during("install", () => installInto(staging, git, target))); };
    const waiting = waitForNoJob(readJobs, prove);
    if (waiting) return waiting;
    playStartsFrom(from);
    // A play that moves a checkout in place acts on what it sees change, so a play that is done over starts from where the first one did.
    if (from !== head) during("play", () => git.read("reset", "--keep", "--quiet", from));
    play();
  } else {
    // `head !== target`: the link is back on the version before. On the target, the play was cut short after the switch, and is run again now.
    if (head !== target && failedLately(previous, target)) return { kind: "held" };
    playStartsFrom(from);
    // No reset: taking a version's own folder back would leave it named for a commit it does not hold.
    onBehalfOf(target, play);
  }
  return { kind: "current", did: `moved ${from} to ${target} with ${copy.play}` };
}

function failedLately(previous: FollowState | null, commit: string): boolean {
  const failure = previous?.failure;
  return failure?.step === "play" && failure.commit === commit && Math.abs(Date.now() - Date.parse(failure.at)) < RETRY_AFTER_MS;
}

/** The outcome to stop at while a job is queued or running, or null. The install is proven between two asks: the second is just before the play that restarts the service. */
function waitForNoJob(readJobs: () => JobsReading, proveInstall: () => void): Outcome | null {
  if (activeJobs(readJobs).length === 0) proveInstall();
  const jobs = activeJobs(readJobs);
  return jobs.length ? { kind: "waiting", reason: `a job is queued or running (${jobs.join(", ")})` } : null;
}

function activeJobs(readJobs: () => JobsReading): string[] {
  const reading = during("jobs", readJobs);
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
