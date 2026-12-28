/** Throwaway git repositories for the tests beside this file. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { exec, mustExec } from "./exec.ts";

export function inTmp(work: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "control-check-"));
  try {
    work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

export const git = (cwd: string, ...args: string[]): string => mustExec(exec, ["git", "-c", "user.email=check@example.invalid", "-c", "user.name=check", ...args], cwd);

export function repository(root: string, files: Record<string, string>): string {
  write(root, files);
  git(root, "init", "--quiet");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "first");
  return git(root, "rev-parse", "HEAD").trim();
}
