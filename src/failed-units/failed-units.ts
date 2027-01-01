/**
 * A FAILED UNIT OF THE CONTROL PLANE THAT IS NOT ABOUT A FLEET BOX, AS `fleet status` LISTS IT (A11-1248).
 *
 * `a11y-gate-heartbeat.service` tells the chairman over Telegram when the agents host stops answering. If its Telegram token dies it can only fail its unit, and
 * nothing read that. The board reads one list, `boxAlerts`, so a failed unit is an entry there, as control's own checkouts are (`checkout-follow/alerts.ts`).
 *
 * A unit that is running again says nothing about the run before it (systemd clears `Result` at a start), so the journal is asked how the last finished run
 * ended: a heartbeat fires every minute, and a read that met it running would otherwise list nothing.
 *
 * Builtin-only (ADR 0012). Read-only. An entry holds no address and no token: every word of it is from here, or is systemd's own result word.
 */
import { execFileSync } from "node:child_process";

/** The units watched. One that reaches the board by its own entry already (the sweep, the drift check, the freeze, the checkout followers) is not added here. */
export const WATCHED_UNITS = ["a11y-gate-heartbeat.service"];

export type UnitAlert = { box: string; condition: "off-build"; since: string; check: "unit"; reason: string };

/** Runs a command on this host and answers its stdout; throws when it cannot. */
export type Ask = (file: string, args: string[]) => string;

const askHere: Ask = (file, args) => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 });

/** systemd's own message IDs for a run that ended: failed, and succeeded. */
const FAILED_MESSAGE = "d9b373ed55a64feb8242e02dbe79a49c";
const SUCCEEDED_MESSAGE = "7ad2d189f7e94e70a38c781354912448";

/** A oneshot reads `activating` while it runs; `deactivating` is on the way out of that run. */
const RUNNING_STATES = ["activating", "deactivating"];

/** `since` is null when systemd names no time for the run: the failure is listed all the same. */
type FailedRun = { since: string | null; result: string };

function show(unit: string, ask: Ask): Map<string, string> {
  const text = ask("systemctl", ["show", "--timestamp=unix", "-p", "ActiveState", "-p", "Result", "-p", "InactiveEnterTimestamp", unit]);
  return new Map(text.split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()] as const));
}

/** `@1798828016` of `--timestamp=unix`, or null for a property that is empty or absent. */
function isoOf(stamp = ""): string | null {
  const seconds = /^@(\d+)$/.exec(stamp)?.[1];
  return seconds === undefined ? null : new Date(Number(seconds) * 1000).toISOString();
}

/** How the last run that finished ended, or null when it succeeded or the journal holds none. */
function lastFinishedFailure(unit: string, ask: Ask): FailedRun | null {
  const line = ask("journalctl", ["-u", unit, `MESSAGE_ID=${FAILED_MESSAGE}`, `MESSAGE_ID=${SUCCEEDED_MESSAGE}`, "-n", "1", "-o", "json", "--no-pager"]).trim();
  if (line === "") return null;
  const entry = JSON.parse(line) as { MESSAGE_ID?: string; UNIT_RESULT?: string; __REALTIME_TIMESTAMP?: string };
  if (entry.MESSAGE_ID !== FAILED_MESSAGE) return null;
  return { since: new Date(Number(entry.__REALTIME_TIMESTAMP) / 1000).toISOString(), result: entry.UNIT_RESULT ?? "unknown" };
}

/** The failed run `unit` stands on, or null. Throws when systemd cannot be asked. */
function failedRun(unit: string, ask: Ask): FailedRun | null {
  const state = show(unit, ask);
  const active = state.get("ActiveState");
  if (!active) throw new Error("no ActiveState");
  if (RUNNING_STATES.includes(active)) return lastFinishedFailure(unit, ask);
  if (active !== "failed") return null;
  return { since: isoOf(state.get("InactiveEnterTimestamp")), result: state.get("Result") || "unknown" };
}

const alertOf = (unit: string, since: string, reason: string): UnitAlert => ({ box: `control-machine:${unit}`, condition: "off-build", since, check: "unit", reason });

const journalOf = (unit: string): string => `journalctl -u ${unit} -n 30 on the control plane`;

/** One entry for each watched unit whose last run failed, and one for each that could not be asked about: never an empty list for "could not tell". */
export function failedUnitAlerts({ now = new Date(), ask = askHere, units = WATCHED_UNITS }: { now?: Date; ask?: Ask; units?: string[] } = {}): UnitAlert[] {
  return units.flatMap((unit) => {
    try {
      const failed = failedRun(unit, ask);
      return failed ? [alertOf(unit, failed.since ?? now.toISOString(), `${unit} failed (result ${failed.result}). See: ${journalOf(unit)}`)] : [];
    } catch {
      return [alertOf(unit, now.toISOString(), `systemd could not be asked whether ${unit} failed. See: ${journalOf(unit)}`)];
    }
  });
}
