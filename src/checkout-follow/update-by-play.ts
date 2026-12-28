import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { StepFailure, during, onBehalfOf } from "./failure.ts";
import { fetchMain, followablePosition } from "./git.ts";
import type { Git } from "./git.ts";
import { withStaging } from "./packages.ts";
import { runRecorded } from "./run-recorded.ts";
import type { Attempt, Copy, Outcome } from "./run-recorded.ts";
import type { FollowState } from "./state.ts";

/**
 * A copy that its own play moves: the play builds the version in a folder of its own, switches a link to it, restarts what has to run it and reads that back. So
 * nothing that runs from the copy has to end first.
 */
export type PlayedCopy = Copy & {
  /** Why the play may not run now, or null. Asked only when there is something to move. */
  mustWait?: () => string | null;
  /** A file name in `ansible/`. */
  play: string;
  playArgs: string[];
};

/** Above the job service's own 880 s stop limit, twice over. */
const PLAY_TIMEOUT_MS = 30 * 60_000;
/** A version whose play failed, with the link back on the one before, is tried again after this long. A new commit is tried at once. */
const RETRY_AFTER_MS = 60 * 60_000;

/** Bring the copy to `main` by its play, when it is behind. Returns the exit code. */
export const updateByPlay = (copy: PlayedCopy): number => runRecorded(copy, (attempt) => update(copy, attempt));

function update(copy: PlayedCopy, { git, gitDir, previous, playStartsFrom }: Attempt): Outcome {
  fetchMain(git, { unlessWithinMs: 0 });
  const { head, target, relation } = followablePosition(git);
  // A play that failed or was killed may have switched the link to `main` and gone no further. A version ahead of `main` is a branch somebody put there since.
  const unfinishedFrom = head === target ? previous?.unfinishedPlayFrom ?? null : null;
  if (relation === "current" && unfinishedFrom === null) return { kind: "current", did: null };
  // `head !== target`: the link is back on the version before. On the target, the play was cut short after the switch, and is run again now.
  if (head !== target && failedLately(previous, target)) return { kind: "held" };
  const waiting = copy.mustWait?.();
  if (waiting) return { kind: "waiting", wait: "jobs-running", reason: waiting };
  const from = unfinishedFrom ?? head;
  playStartsFrom(from);
  onBehalfOf(target, () => {
    withStaging(gitDir, (staging) => during("play", () => runPlay(copy, { staging, git, commit: target })));
    if (!git.succeeds("merge-base", "--is-ancestor", target, "HEAD")) throw new StepFailure("play", `${copy.play} succeeded and ${copy.checkout} is still not on ${target}`);
  });
  return { kind: "current", did: `moved ${from} to ${target} with ${copy.play}` };
}

function failedLately(previous: FollowState | null, commit: string): boolean {
  const failure = previous?.failure;
  return failure?.step === "play" && failure.commit === commit && Math.abs(Date.now() - Date.parse(failure.at)) < RETRY_AFTER_MS;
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
