/**
 * What a trial deploy did to each box it named (A11-699). `deploy.yml` drops a failed trial box and the others go on, so Ansible's exit status no
 * longer says which boxes took the release: this reads the unit's own journal for that. Pure, so it is tested on recorded text.
 */

/** One box a trial deploy did not finish on, and the first thing the log says about why. */
export type DroppedBox = { box: string; why: string };

/** Which of the named boxes took the release and which were dropped, in the order the boxes were named. */
export type TrialOutcome = { deployed: string[]; dropped: DroppedBox[] };

const NO_RECAP = "no PLAY RECAP line: the play never reached it";
const MAX_WHY = 240;

/** `a11y-worker-6 : ok=18 changed=4 unreachable=0 failed=0 ...` as a box and its counts, or null for any other line. */
function recapLine(line: string): { box: string; ok: number; unreachable: number; failed: number } | null {
  const m = line.match(/^(\S+)\s*:\s*ok=(\d+)\b.*?\bunreachable=(\d+)\b.*?\bfailed=(\d+)\b/);
  return m ? { box: m[1]!, ok: Number(m[2]), unreachable: Number(m[3]), failed: Number(m[4]) } : null;
}

/** What a fatal line says about why, in either result format: JSON on the line, or (`callback_result_format = yaml`, as ansible.cfg sets) `msg:` or `stderr:` on the indented lines below it. */
function reasonOf(inline: string, following: string[]): string {
  const json = inline.match(/"(?:msg|stderr)":\s*"((?:[^"\\]|\\.)*)"/)?.[1];
  if (json !== undefined) return json;
  for (const line of following) {
    if (!/^\s/.test(line)) break;
    const yaml = line.match(/^\s+(?:msg|stderr):\s*(.*)$/)?.[1];
    if (yaml) return yaml.replace(/^['"]|['"]$/g, "");
  }
  return inline;
}

/** The first `fatal: [box]: FAILED!` or `UNREACHABLE!` line of each box, with the reason it gives. */
function firstFatalByBox(log: string): Map<string, string> {
  const first = new Map<string, string>();
  const lines = log.split("\n");
  lines.forEach((line, index) => {
    const m = line.match(/^fatal: \[([^\]]+)\]: (FAILED|UNREACHABLE)!\s*=>\s*(.*)$/);
    if (!m || first.has(m[1]!)) return;
    first.set(m[1]!, `${m[2] === "UNREACHABLE" ? "unreachable" : "failed"}: ${reasonOf(m[3]!, lines.slice(index + 1))}`.slice(0, MAX_WHY));
  });
  return first;
}

/** Each box's PLAY RECAP line, the last one winning. */
function recapsByBox(log: string): Map<string, NonNullable<ReturnType<typeof recapLine>>> {
  const recap = log.split(/^PLAY RECAP\b.*$/m).slice(1).join("\n");
  const recaps = new Map<string, NonNullable<ReturnType<typeof recapLine>>>();
  for (const line of recap.split("\n")) {
    const parsed = recapLine(line);
    if (parsed) recaps.set(parsed.box, parsed);
  }
  return recaps;
}

/** The boxes the PLAY RECAP lists. */
export function recapBoxes(log: string): string[] {
  return [...recapsByBox(String(log ?? "")).keys()];
}

/**
 * Judge each named box from the followed unit's log: deployed when the PLAY RECAP lists it with no failure and no unreachable and at least one task
 * that ran, dropped otherwise, with the first fatal line the log holds for it, or the missing recap line.
 */
export function trialOutcome({ boxes, log }: { boxes: string[]; log: string }): TrialOutcome {
  const text = String(log ?? "");
  const recaps = recapsByBox(text);
  const fatal = firstFatalByBox(text);
  const outcome: TrialOutcome = { deployed: [], dropped: [] };
  for (const box of boxes) {
    const seen = recaps.get(box);
    if (!seen) outcome.dropped.push({ box, why: fatal.get(box) ?? NO_RECAP });
    else if (seen.failed > 0 || seen.unreachable > 0 || seen.ok === 0) {
      outcome.dropped.push({ box, why: fatal.get(box) ?? `PLAY RECAP shows failed=${seen.failed} unreachable=${seen.unreachable} ok=${seen.ok}` });
    } else outcome.deployed.push(box);
  }
  return outcome;
}

/** The report a trial deploy prints: one line per box, then the line a gate pastes into its capture job. */
export function trialReport({ boxes, outcome, release, code }: { boxes: string[]; outcome: TrialOutcome; release: string; code: string }): string {
  const lines = boxes.map((box) => {
    const dropped = outcome.dropped.find((d) => d.box === box);
    return dropped ? `  ${box}  DROPPED: ${dropped.why}` : `  ${box}  deployed ${release} (code ${code})`;
  });
  const list = outcome.deployed.length ? outcome.deployed.join(",") : "(none)";
  lines.push(`  trial on ${outcome.deployed.length} of ${boxes.length} boxes; submit with --boxes ${list}`);
  return lines.join("\n");
}

/** Exit for a trial where some boxes took the release and some were dropped: `2` (lock), `3` (protocol refusal), `4` (followed too long) and `5` (no hosts) are taken. */
export const TRIAL_PARTIAL_EXIT = 6;

/**
 * How a finished trial deploy ends: its per-box report, and the exit it asks for. `exit` is null when the ordinary ending stands: no box took the
 * release (Ansible's own status, or the no-hosts refusal), or every box did and Ansible agreed.
 */
export function trialEnding({ boxes, log, release, code }: { boxes: string[]; log: string; release: string; code: string }): { report: string; exit: number | null } {
  const outcome = trialOutcome({ boxes, log });
  return { report: trialReport({ boxes, outcome, release, code }), exit: outcome.deployed.length > 0 && outcome.dropped.length > 0 ? TRIAL_PARTIAL_EXIT : null };
}
