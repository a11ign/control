/**
 * WHICH PACKAGE TESTS A CHANGE REACHES (A11-1067). `rstest run --related` follows imports, and many of this package's tests read a playbook, a root file
 * or a directory listing instead, which an import graph cannot see. So the list handed to it holds those readers too.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { LAID } from "./core.ts";
import { type Exec, mustExec } from "./exec.ts";

export interface Change {
  path: string;
  status: "added" | "modified" | "deleted";
}

const STATUS: Record<string, Change["status"]> = { A: "added", D: "deleted" };

function zeroSeparated(run: Exec, command: readonly string[], cwd: string): string[] {
  return mustExec(run, command, cwd).split("\0").filter(Boolean);
}

/** Everything that differs from where this branch left `origin/main`: committed, staged, unstaged and untracked. A rename is a deletion and an addition. */
export function changesSinceMain(checkout: string, run: Exec): Change[] {
  const base = mustExec(run, ["git", "merge-base", "origin/main", "HEAD"], checkout).trim();
  const tracked = zeroSeparated(run, ["git", "diff", "--name-status", "--no-renames", "-z", base], checkout);
  const changes: Change[] = [];
  for (let index = 0; index < tracked.length; index += 2) {
    changes.push({ status: STATUS[tracked[index]] ?? "modified", path: tracked[index + 1] });
  }
  const untracked = zeroSeparated(run, ["git", "ls-files", "-z", "--others", "--exclude-standard"], checkout);
  return [...changes, ...untracked.map((path) => ({ status: "added" as const, path }))];
}

const isTest = (path: string): boolean => path.startsWith("src/") && path.endsWith(".test.ts");

const LISTS_A_DIRECTORY = /readdirSync|readdir\(|walkTree|globSync|ls-files/;

/** A quoted string ending in the file's name, as a whole path segment: `"ansible/deploy.yml"` names `deploy.yml`, `"redeploy.yml"` does not. */
function namedBy(source: string, name: string): boolean {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`["'\`](?:[^"'\`\\n]*/)?${literal}["'\`]`).test(source);
}

const inPackage = (path: string): boolean => path === "package.json" || LAID.some((laid) => path === laid || path.startsWith(`${laid}/`));

function sourceFiles(checkout: string): string[] {
  return (readdirSync(join(checkout, "src"), { recursive: true }) as string[]).filter((path) => path.endsWith(".ts")).map((path) => `src/${path}`);
}

export interface Selection {
  /** Changed test files: always run, and first. */
  changedTests: string[];
  /** What `rstest run --related` is given, to find the other tests the change reaches. */
  related: string[];
  /** Changed `*.fixture.ts` files: the harness of the tests beside them, so a slow one of those is run and not only named (A11-1085). */
  changedFixtures: string[];
}

export function selectTests(checkout: string, changes: readonly Change[]): Selection {
  const reaching = changes.filter((change) => inPackage(change.path));
  const here = (path: string): boolean => existsSync(join(checkout, path));
  const changed = reaching.map((change) => change.path).filter(here);
  const names = [...new Set(reaching.map((change) => basename(change.path)))];
  // Only these can change what a directory listing holds, or be read by a test that lists one and names no file.
  // An edit of a `.ts` file changes neither, but a test that scans the sources reads what it says (A11-1248). A module that lists a directory is then left out: it would pull in all its importers.
  const listingsReached = reaching.some((change) => change.status !== "modified" || !change.path.endsWith(".ts"));
  const listingCounts = (path: string): boolean => listingsReached || (reaching.length > 0 && isTest(path));
  const readers = sourceFiles(checkout).filter((path) => {
    const source = readFileSync(join(checkout, path), "utf8");
    return names.some((name) => namedBy(source, name)) || (listingCounts(path) && LISTS_A_DIRECTORY.test(source));
  });
  const modules = changed.filter((path) => path.startsWith("src/") && path.endsWith(".ts"));
  return { changedTests: changed.filter(isTest), related: [...new Set([...modules, ...readers])].sort(), changedFixtures: modules.filter((path) => path.endsWith(".fixture.ts")) };
}
