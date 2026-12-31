/**
 * `fleet trial ...` ON THE HOST THAT ASKS (A11-1092): hands the arguments to the remote half (`commands.ts`, through `remote.ts`), and prints its answer, as
 * JSON with `--json` and in lines without. Exit 0 when it answered, 2 for a refusal, a usage error or a control plane that could not be reached.
 */
import { idleWords } from "../fleet-trials.ts";
import type { IdleAnswer, KeepAnswer, NoticesAnswer, ToldAnswer, WaitAnswer } from "./commands.ts";

export type TrialClientDeps = {
  call: (args: string[]) => { reached: boolean; code: number | null; stdout: string; stderr: string };
  out: (text: string) => void;
  err: (text: string) => void;
  now: () => number;
};

const USAGE = "usage: fleet trial wait --label <ticket> --boxes <n>|--box <names>|--stop | told <ask> | keep <box> --label <ticket> --for <time> --reason <why> | idle | notices   [--json]";

function waitLines({ ticket, waiting, free, asks, unread }: WaitAnswer): string[] {
  const standing = waiting ? `${ticket} waits${free === null ? "" : `; free for it now: ${free.join(", ") || "none"}`}` : `${ticket} waits no more`;
  return [standing, ...(unread === null ? [] : [`nobody is asked, because the fleet could not be read: ${unread}`]),
    ...asks.flatMap((ask) => [`${"box" in ask ? "ask" : "notice"} ${ask.id}, not told yet, for ${ask.holder}:`, `  ${ask.text}`])];
}

const noticesLines = ({ asks, unread }: NoticesAnswer): string[] => {
  if (unread !== null) return [`nobody is told, because the fleet could not be read: ${unread}`];
  return asks.length ? asks.flatMap((ask) => [`notice ${ask.id}, not told yet, for ${ask.holder}:`, `  ${ask.text}`]) : ["no holder has anything to be told"];
};

function idleLines({ unread, boxes, waits, history }: IdleAnswer, now: number): string[] {
  const rows = (boxes ?? []).map((box) => `${box.box}  ${box.holder}  ${idleWords(box.holder, box, now) || "in use"}`);
  return [
    ...(unread === null ? [] : [`unread: ${unread}`]),
    ...(boxes !== null && !rows.length ? ["no box is on trial"] : rows),
    ...waits.map(({ ticket, want, since }) => `${ticket} waits since ${since} for ${"count" in want ? `${want.count} box(es)` : want.boxes.join(", ")}`),
    ...history.map((entry) => `closed ${entry.closedAt}: ${entry.box} (${entry.holder}), idle since ${entry.idleSince}: ${entry.outcome}`),
  ];
}

const LINES: Record<string, (answer: unknown, now: number) => string[]> = {
  wait: (answer) => waitLines(answer as WaitAnswer),
  told: (answer) => { const { id, toldAt } = answer as ToldAnswer; return [`${id} told at ${toldAt}`]; },
  keep: (answer) => { const { box, holder, until, reason } = answer as KeepAnswer; return [`${box} is kept by ${holder} until ${until}: ${reason}`]; },
  idle: (answer, now) => idleLines(answer as IdleAnswer, now),
  notices: (answer) => noticesLines(answer as NoticesAnswer),
};

/** `notices` is an option of `trial-wait` on the control plane: `remote.ts` hands every `trial-` command its arguments, and a new remote command would need registering there. */
const REMOTE: Record<string, string[]> = { notices: ["trial-wait", "--notices"] };

/** What may follow `fleet trial`. */
export const TRIAL_SUBCOMMANDS: readonly string[] = Object.keys(LINES);

export function trialClient(sub: string | undefined, args: string[], deps: TrialClientDeps): number {
  if (!sub || !Object.hasOwn(LINES, sub)) { deps.err(`${USAGE}\n`); return 2; }
  const reply = deps.call([...(REMOTE[sub] ?? [`trial-${sub}`]), ...args.filter((arg) => arg !== "--json")]);
  if (!reply.reached || reply.code !== 0) { deps.err(`${reply.stderr.trim() || `the control plane answered ${reply.code}`}\n`); return 2; }
  deps.out(args.includes("--json") ? reply.stdout : `${LINES[sub]!(JSON.parse(reply.stdout), deps.now()).join("\n")}\n`);
  return 0;
}
