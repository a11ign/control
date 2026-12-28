/** The one way `scripts/check/` starts a program. */
import { spawnSync } from "node:child_process";

export interface ExecResult {
  ok: boolean;
  /** Empty when the output was streamed. */
  output: string;
}

export type Exec = (command: readonly string[], cwd: string, options?: { stream?: boolean; env?: Record<string, string> }) => ExecResult;

/** Set when a git hook starts the check; each would point the core's and the layers' git commands at the caller's repository. */
const GIT_LOCATION = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_PREFIX"];

const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

export const exec: Exec = ([program, ...args], cwd, { stream = false, env = {} } = {}) => {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !GIT_LOCATION.includes(name)));
  const run = spawnSync(program, args, {
    cwd, env: { ...inherited, ...env }, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES, stdio: stream ? "inherit" : "pipe",
  });
  const output = [run.stdout, run.stderr, run.error?.message].filter(Boolean).join("\n");
  return { ok: run.status === 0, output };
};

/** The output of a command that has to work for anything after it to mean something. */
export function mustExec(run: Exec, command: readonly string[], cwd: string): string {
  const result = run(command, cwd);
  if (!result.ok) throw new Error(`\`${command.join(" ")}\` failed in ${cwd}:\n${result.output}`);
  return result.output;
}
