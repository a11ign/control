/** Versions of the `fleet` command go once nothing can be using them (A11-1068). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxGitEnv } from "./git-safe-env.ts";
import { removeOldVersions } from "./old-versions.ts";

const HOUR = 60 * 60_000;
const NOW = Date.parse("2026-12-27T12:00:00Z");

/** A versions root with these folders, a link to the first, and a repository with a worktree for each. */
function withVersions(names: string[], body: (at: { root: string; link: string; versions: string; git: (...args: string[]) => string; use: (name: string) => void }) => void): void {
  const top = mkdtempSync(join(tmpdir(), "old-versions-"));
  const root = join(top, "fleet-cli-versions"), versions = join(root, "versions"), link = join(top, "fleet-cli");
  const git = (...args: string[]): string => {
    const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", join(root, "repo.git"), ...args], { encoding: "utf8", env: sandboxGitEnv() });
    if (done.status !== 0) throw new Error(done.stderr);
    return done.stdout.trim();
  };
  const use = (name: string): void => { rmSync(link, { force: true }); symlinkSync(join(versions, name), link); };
  try {
    mkdirSync(join(root, "repo.git"), { recursive: true });
    mkdirSync(versions);
    git("init", "--bare", "--quiet");
    const commit = git("commit-tree", "-m", "x", git("mktree"));
    for (const name of names) git("worktree", "add", "--detach", "--quiet", join(versions, name), commit);
    if (names[0]) use(names[0]);
    body({ root, link, versions, git, use });
  } finally { rmSync(top, { recursive: true, force: true }); }
}

const folders = (versions: string): string[] => readdirSync(versions).filter((name) => !name.endsWith(".left")).sort();

test("the linked version is never removed, one replaced 24 h ago stays, and one replaced more than 25 h ago goes with its worktree", () => withVersions(["now", "was"], ({ root, link, versions, git }) => {
  assert.deepEqual(removeOldVersions({ link, root }, NOW), []);
  assert.equal(readFileSync(join(versions, "was.left"), "utf8").trim(), new Date(NOW).toISOString());
  assert.ok(!existsSync(join(versions, "now.left")));
  assert.deepEqual(removeOldVersions({ link, root }, NOW + 24 * HOUR), []);
  assert.deepEqual(removeOldVersions({ link, root }, NOW + 25 * HOUR), [], "the limit itself is not past it");
  assert.deepEqual(removeOldVersions({ link, root }, NOW + 25 * HOUR + 1), ["was"]);
  assert.deepEqual([folders(versions), existsSync(join(versions, "was.left"))], [["now"], false]);
  assert.equal(git("worktree", "list").split("\n").length, 2);
  assert.deepEqual(removeOldVersions({ link, root }, NOW + 500 * HOUR), []);
}));

test("a folder named for the running commit stays however long ago the link left it", () => withVersions(["now", "abc", "before-abc", "was"], ({ root, link }) => {
  removeOldVersions({ link, root, running: "abc" }, NOW);
  assert.deepEqual(removeOldVersions({ link, root, running: "abc" }, NOW + 500 * HOUR), ["was"]);
}));

test("a version that is linked again loses its mark, and its 25 h start over when it is replaced again", () => withVersions(["a", "b"], ({ root, link, versions, use }) => {
  removeOldVersions({ link, root }, NOW);
  use("b");
  removeOldVersions({ link, root }, NOW + 20 * HOUR);
  assert.ok(!existsSync(join(versions, "b.left")));
  use("a");
  assert.deepEqual(removeOldVersions({ link, root }, NOW + 40 * HOUR), []);
  assert.deepEqual(folders(versions), ["a", "b"]);
}));

test("a mark that cannot be read is written again, and one whose folder is gone is removed", () => withVersions(["now", "was"], ({ root, link, versions }) => {
  writeFileSync(join(versions, "was.left"), "garbage\n");
  writeFileSync(join(versions, "gone.left"), new Date(NOW).toISOString());
  removeOldVersions({ link, root }, NOW);
  assert.equal(readFileSync(join(versions, "was.left"), "utf8").trim(), new Date(NOW).toISOString());
  assert.ok(!existsSync(join(versions, "gone.left")));
}));

test("with no link to read, nothing is marked or removed", () => withVersions(["a", "b"], ({ root, link, versions }) => {
  rmSync(link);
  assert.deepEqual(removeOldVersions({ link, root }, NOW + 500 * HOUR), []);
  assert.deepEqual(readdirSync(versions).sort(), ["a", "b"]);
}));

test("a host with no versions folder yet has nothing to remove", () => withVersions([], ({ root, link, versions }) => {
  rmSync(versions, { recursive: true });
  symlinkSync(root, link);
  assert.deepEqual(removeOldVersions({ link, root }, NOW), []);
}));

test("nothing outside `versions/` is touched, not even through a link inside it", () => withVersions(["now"], ({ root, link, versions }) => {
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep"), "x");
  symlinkSync(outside, join(versions, "elsewhere"));
  removeOldVersions({ link, root }, NOW);
  removeOldVersions({ link, root }, NOW + 500 * HOUR);
  assert.ok(existsSync(join(outside, "keep")));
  assert.ok(existsSync(join(root, "repo.git")));
  assert.deepEqual(readdirSync(versions).sort(), ["elsewhere", "now"]);
}));
