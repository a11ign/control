/**
 * ONE RUN OF A PLAY AT A TIME, AND A CUT-OFF PLAY IS NEVER REPORTED AS COMPLETED (A11-901).
 *
 * Every run of a playbook is the one unit `a11y-fleet-<playbook>`. A second run stopped it to free the name, mid-reboot, and the first
 * run's follower read the stopped unit as success. The running unit decides here, not the fleet lock: the lock lets the same operation
 * take it again, so that a crashed run can be retried.
 *
 * Builtin-only and pure (ADR 0012): `fleet-playbook.ts` supplies the ssh.
 */

/** A second run of a play that is still running, refused inside the control plane's start command. `EX_TEMPFAIL`: try again later. */
export const PLAY_RUNNING_EXIT_CODE = 75;
/** The start command could not read the unit's state, so it started and stopped nothing. `EX_UNAVAILABLE`. */
export const PLAY_UNREADABLE_EXIT_CODE = 69;
/** The play was stopped or replaced before its result could be read, or ended 0 with no `PLAY RECAP`. */
export const INTERRUPTED_EXIT_CODE = 7;

const UNIT_PROPERTIES = ["InvocationID", "ActiveState", "SubState", "ExecMainStatus", "ExecMainStartTimestamp"];
const IN_PROGRESS_ACTIVE_STATES = ["activating", "deactivating", "reloading"];

export type UnitState = { invocation: string; active: string; sub: string; status: string; since: string };

export function playUnitName(chosen: string): string {
  return `a11y-fleet-${chosen.replace(/\.yml$/, "")}`;
}

/** ONE `systemctl show`, so the values come from one reading. A unit that does not exist still answers: `inactive`, with no invocation. */
export function unitStateCommand(unit: string): string {
  return `systemctl show ${UNIT_PROPERTIES.map((name) => `-p ${name}`).join(" ")} ${unit} 2>/dev/null || true`;
}

export function parseUnitState(text: string): UnitState {
  const values = new Map(text.split("\n").map((line) => {
    const equals = line.indexOf("=");
    return [line.slice(0, equals), line.slice(equals + 1).trim()] as const;
  }));
  const value = (name: string) => values.get(name) ?? "";
  return { invocation: value("InvocationID"), active: value("ActiveState"), sub: value("SubState"),
    status: value("ExecMainStatus"), since: value("ExecMainStartTimestamp") };
}

/** A stopping unit is still in progress: ansible is running until it has gone. `active (exited)`, `failed` and `inactive` are ended. */
export function isInProgress({ active, sub }: Pick<UnitState, "active" | "sub">): boolean {
  return IN_PROGRESS_ACTIVE_STATES.includes(active) || sub === "running";
}

/**
 * The start, under one `flock` per unit: read the state again, refuse a run in progress, and only then stop the ended unit and start.
 * `then` is everything that follows the check. The descriptor form, because `then` already carries quoted JSON.
 */
export function guardedStart({ unit, then }: { unit: string; then: string }): string {
  const running = [...IN_PROGRESS_ACTIVE_STATES.map((state) => `*ActiveState=${state}*`), "*SubState=running*"].join("|");
  return `exec 9>/run/${unit}.start.lock || exit 1; flock 9 || exit 1; `
    + `state=$(systemctl show -p ActiveState -p SubState ${unit} 2>/dev/null); `
    // The running states first; an answer with no ActiveState is one that could not be read, and could not ask is not may proceed.
    + `case "$state" in ${running}) exit ${PLAY_RUNNING_EXIT_CODE};; *ActiveState=?*) ;; *) exit ${PLAY_UNREADABLE_EXIT_CODE};; esac; `
    + then;
}

export type FollowVerdict =
  | { kind: "follow" }
  | { kind: "finished"; status: number }
  | { kind: "interrupted"; replaced: boolean };

/**
 * What one reading says about the invocation being followed (`known`, empty until one is seen). `replaced` is true when another run
 * holds the unit now. A reading with no `ActiveState` is unread, so the follow goes on. An unknown status is never 0.
 */
export function followVerdict(known: string, state: UnitState): FollowVerdict {
  if (!state.active) return { kind: "follow" };
  if (known && state.invocation !== known) return { kind: "interrupted", replaced: isInProgress(state) };
  if (isInProgress(state)) return { kind: "follow" };
  // `--remain-after-exit` keeps the id of a run that ended by itself, so an ended unit without one is gone.
  if (!state.invocation || !/^\d+$/.test(state.status)) return { kind: "interrupted", replaced: false };
  return { kind: "finished", status: Number(state.status) };
}

/** What a command had done by the time the start itself refused it; `locked` for a play that takes the fleet lock. */
function doneBeforeStart(locked: boolean): string {
  return "This command started no play and stopped none. It had already moved the control plane's checkout"
    + `${locked ? " and taken the fleet lock" : ""}.`;
}

/** The early refusal (no `atStart`), and the start's own. */
export function runningRefusal({ chosen, unit, since, atStart }: { chosen: string; unit: string; since: string; atStart?: { locked: boolean } }): string {
  const did = atStart ? doneBeforeStart(atStart.locked) : "This command changed nothing.";
  return `REFUSING ${chosen}: it is already running as ${unit}${since ? `, since ${since}` : ""}. ${did}\n`
    + `  Watch it on the control plane with: journalctl -fu ${unit}\n  Run this command again once it has ended.`;
}

export function unreadableRefusal({ chosen, unit, why, atStart }: { chosen: string; unit: string; why: string; atStart?: { locked: boolean } }): string {
  const did = atStart ? doneBeforeStart(atStart.locked) : "This command changed nothing.";
  return `REFUSING ${chosen}: could not read whether ${unit} is running (${why}). ${did} Could not ask is not may proceed.`;
}

export function startedMessage({ unit, host }: { unit: string; host: string }): string {
  return `  started as ${unit} on ${host}. It now outlives this terminal.\n`
    + `  if this command dies, the play does not. Watch it with:\n    ssh root@${host} 'journalctl -fu ${unit}'\n`
    + "  Running the same command again is refused until the play ends.\n\n";
}

export function interruptedMessage({ chosen, unit, limitFlag, why }: { chosen: string; unit: string; limitFlag: string | undefined; why: string }): string {
  const boxes = limitFlag ? ` Boxes in --limit: ${limitFlag}.` : "";
  return `\n  ${chosen} INTERRUPTED: ${why}. A box may have been left mid-reboot.${boxes}\n`
    + `  Run the same command again (it is refused while ${unit} is still running).\n`;
}
