/**
 * THE CLIENT HALF OF `fleet status [--json]` (A11-784): the control plane's box record, as the board reads it.
 *
 * Runs `remote.ts` on the control plane (`call`, over the SSH route every `fleet` command uses), checks the answer is whole JSON with a `boxAlerts` list, and
 * prints it, or a short table without `--json`. The agents host's own checkout is added here, because only this host can read it (A11-839). Read-only. Exit 0 whenever the record was read, alerts or none: the board rejects any other code. Exit 1
 * when it could not be read, with one first line on stderr that says why; 2 for an unknown flag.
 */
import { parseArgs } from "node:util";
import type { BoxAlert, BoxStatus } from "./remote.ts";
import { alertsIn, judgeCopy, readInstalledCli } from "../checkout-follow/alerts.ts";
import type { CopyReading, CopyStatus } from "../checkout-follow/alerts.ts";
import { parkedLines } from "../fleet-parked.ts";
import { asleepLine, asleepUnreadLine } from "../fleet-asleep/asleep.ts";
import { trialIdleUnreadLine, trialLines, trialsUnreadLine } from "../fleet-trials.ts";

export type StatusReply = { reached: boolean; code: number | null; stdout: string; stderr: string };
export type StatusDeps = {
  /** The remote half, run on the control plane with a limit on the whole call. */
  call: () => StatusReply;
  out: (text: string) => void;
  err: (text: string) => void;
  /** The checkout this command runs from, when a timer keeps it on `main`; null for any other. */
  installedCli?: () => CopyReading | null;
  now?: () => Date;
};

export const STATUS_EXIT = { OK: 0, UNREAD: 1, USAGE: 2 } as const;

const HOUR_MS = 3_600_000;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The answer as a `BoxStatus`, or why it is not one. */
function parsed(stdout: string): BoxStatus | string {
  let answer: unknown;
  try { answer = JSON.parse(stdout); } catch (error) {
    return `the control plane answered, but its answer is not whole JSON (${Buffer.byteLength(stdout)} bytes; ${(error as Error).message})`;
  }
  if (!isObject(answer) || !Array.isArray(answer.boxAlerts)) return "the control plane answered, but its answer has no boxAlerts list";
  return answer as BoxStatus;
}

const age = (alert: BoxAlert, readAt: string): string => `${Math.floor((Date.parse(readAt) - Date.parse(alert.since)) / HOUR_MS)} h`;

/** The control plane's answer with this host's own checkout beside its two. `?? []`: `/root/control` can be a build behind this client, and its answer then has no `copies`. */
function withInstalledCli(status: BoxStatus, installed: CopyReading | null, now: Date): BoxStatus {
  if (installed === null) return status;
  const judged = judgeCopy(installed, { now });
  return { ...status, boxAlerts: [...status.boxAlerts, ...alertsIn([judged])], copies: [...status.copies ?? [], judged.status] };
}

function copyLine({ copy, commit, behindSince, failure }: CopyStatus): string {
  const stands = [failure, behindSince && `behind main since ${behindSince}`].filter(Boolean).join("; ");
  return `copy ${copy} at ${commit?.slice(0, 9) ?? "an unknown commit"}: ${stands || "on main"}`;
}

/** One line per box or copy (name, condition, hours, since), or that no box is over its threshold; then each parked box, each asleep one, each trial, each copy and the sweep's time. */
export function tableOf(status: BoxStatus): string[] {
  const lines = status.boxAlerts.length === 0
    ? ["no box is over its threshold"]
    : status.boxAlerts.map((alert) => `${alert.box}  ${alert.condition}  ${age(alert, status.readAt)}  since ${alert.since}`);
  // `?? []`: `/root/control` can be a build behind this client, and its answer then has no `parked`, `asleep`, `trials` or `copies`.
  const trials = status.trialsUnread ? [trialsUnreadLine(status.trialsUnread)] : trialLines(status.trials ?? [], Date.parse(status.readAt));
  if (status.trialIdleUnread) trials.push(trialIdleUnreadLine(status.trialIdleUnread));
  const asleep = [...(status.asleep ?? []).map(asleepLine), ...(status.asleepUnread ? [asleepUnreadLine(status.asleepUnread)] : [])];
  return [...lines, ...parkedLines(status.parked ?? []), ...asleep, ...trials, ...(status.copies ?? []).map(copyLine), `swept ${status.sweptAt}`];
}

export function statusCommand(args: string[], deps: StatusDeps): number {
  let json: boolean;
  try { json = parseArgs({ args, strict: true, allowPositionals: false, options: { json: { type: "boolean" } } }).values.json === true; } catch (error) {
    deps.err(`${(error as Error).message}\nusage: fleet status [--json]\n`);
    return STATUS_EXIT.USAGE;
  }
  let reply: StatusReply;
  try { reply = deps.call(); } catch (error) { deps.err(`could not start the read of the control plane: ${(error as Error).message}\n`); return STATUS_EXIT.UNREAD; }
  if (!reply.reached) { deps.err(`could not reach the control plane: ${reply.stderr.trim() || `it answered ${reply.code}`}\n`); return STATUS_EXIT.UNREAD; }
  if (reply.code !== 0) { deps.err(`${reply.stderr.trim() || `the control plane answered ${reply.code}`}\n`); return STATUS_EXIT.UNREAD; }
  const answer = parsed(reply.stdout);
  if (typeof answer === "string") { deps.err(`${answer}\n`); return STATUS_EXIT.UNREAD; }
  const status = withInstalledCli(answer, (deps.installedCli ?? readInstalledCli)(), (deps.now ?? (() => new Date()))());
  deps.out(json ? `${JSON.stringify(status)}\n` : `${tableOf(status).join("\n")}\n`);
  return STATUS_EXIT.OK;
}
