/**
 * EXIT ONLY WHEN WHAT WAS WRITTEN HAS GONE OUT (A11-766). `process.exit` right after `process.stdout.write` drops whatever a pipe has not yet taken: an
 * answer over the first pipe chunk (8 KiB on the control plane, 16 KiB through ssh) arrived cut short. Writes on one stream finish in order, so the
 * callback of an empty write runs only after everything written before it has gone. The exit stays explicit so a stray handle cannot keep a process
 * alive, and it keeps its own code: a reader that has closed (EPIPE) or never reads (`FLUSH_LIMIT_MS`) ends the wait, not the exit code.
 */
export const FLUSH_LIMIT_MS = 10_000;

export function exitWhenFlushed(code: number): Promise<never> {
  const flushed = (stream: NodeJS.WriteStream) => new Promise<void>((resolve) => {
    const limit = setTimeout(resolve, FLUSH_LIMIT_MS);
    const done = () => { clearTimeout(limit); resolve(); };
    stream.once("error", done);
    stream.write("", done);
  });
  return flushed(process.stdout).then(() => flushed(process.stderr)).then(() => process.exit(code));
}
