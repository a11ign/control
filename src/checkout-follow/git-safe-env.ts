/**
 * The environment every `git` here runs in: this process's own, without the `GIT_*` names a hook exports, which would point a spawn at another repository. A copy of the
 * published helper's one rule and not an import of it, because this folder has to run when the installed packages are the broken part (A11-839).
 * `GIT_TERMINAL_PROMPT=0`: a fetch that wants a password fails, and does not wait for a person under a timer.
 */
export function sandboxGitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_"))), GIT_TERMINAL_PROMPT: "0" };
}
