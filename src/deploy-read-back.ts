/**
 * WHICH BOXES A DEPLOY READ BACK (A11-846). `deploy.yml` ends with a `Report` task that prints, for each box that got there,
 * `<box> at <commit> serving <code> (expected <code>)`, after the restart and after `verify-code.yml` compared `/health.code`. A box stopped by
 * another box's failure (`any_errors_fatal`) has the recap of a finished one (`failed=0`) and no such line, so the line is the proof and the recap
 * is not. A line that is missing or cannot be read means NOT read back: the other mistake clears a record for a box still on other code.
 */

const RESULT_HEADER = /^ok: \[([^\]\s]+)\] =>\s*(\{.*)?$/;
const REPORT_CODES = /\bserving ([^\s"']+) \(expected ([^\s"')]+)\)/g;

/**
 * The last run's part of a journal. Read without an invocation id it holds earlier runs too, each ended by its own PLAY RECAP, and a run that died
 * before its recap must not borrow the one before it: that run's part has no recap, so nothing in it reads as deployed or read back.
 */
export function lastRunOf(log: string): string {
  const ends = [...log.matchAll(/^PLAY RECAP\b.*$/gm)].map((recap) => recap.index + recap[0].length);
  const unfinished = /^PLAY \[/m.test(log.slice(ends.at(-1) ?? log.length));
  return log.slice((unfinished ? ends.at(-1) : ends.at(-2)) ?? 0);
}

/** A result's text as one line: the header's own JSON, then the lines indented (or blank) below it, with YAML's folds and escapes undone. */
function resultText(inline: string, following: string[]): string {
  const end = following.findIndex((line) => !/^(\s|$)/.test(line));
  const block = [inline, ...following.slice(0, end === -1 ? following.length : end)].join("\n");
  return block.replace(/\\\n\s*/g, "").replace(/\\n/g, " ").replace(/\s+/g, " ");
}

/** True when this box's result is a Report line whose served code is the expected one. */
function reportsExpectedCode(box: string, text: string): boolean {
  const last = [...text.matchAll(REPORT_CODES)].at(-1);
  return last !== undefined && text.includes(`${box} at `) && last[1] === last[2];
}

/** The boxes the followed log shows serving the code the play expected. */
export function readBackBoxes(log: string): string[] {
  const lines = lastRunOf(String(log ?? "")).split("\n").map((line) => line.replace(/\r$/, ""));
  const boxes = lines.flatMap((line, index) => {
    const header = line.match(RESULT_HEADER);
    if (!header) return [];
    return reportsExpectedCode(header[1]!, resultText(header[2] ?? "", lines.slice(index + 1))) ? [header[1]!] : [];
  });
  return [...new Set(boxes)];
}
