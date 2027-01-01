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
/** The control machine moved, in a file a play reads, off the commit the run was held to (A11-1154): no play was started. */
export const MOVED_ON_STATUS = 72;
/** The play was stopped or replaced before its result could be read, or ended 0 with no `PLAY RECAP`. */
export const INTERRUPTED_EXIT_CODE = 7;

const UNIT_PROPERTIES = ["InvocationID", "ActiveState", "SubState", "ExecMainStatus", "ExecMainStartTimestamp"];
const IN_PROGRESS_ACTIVE_STATES = ["activating", "deactivating", "reloading"];

export type UnitState = { invocation: string; active: string; sub: string; status: string; since: string };

/**
 * What a `deploy.yml` run was, written on its unit (A11-1072): a trial's boxes are read back as a put-back's are, so the journal cannot say.
 * `boxes` (A11-1094) is what it was limited to; a run without them was for the whole fleet, or was started by a command that did not write them.
 */
export type DeployMark = { trial: boolean; startedAt: string; boxes?: string[] };

/** A run of `own-nvda.yml` under a deploy's unit name (A11-1094). It is no deploy: `--record-put-back` never reads it, and the start check reads its boxes. */
export const OWN_NVDA_DESCRIPTION = "a11y-own-nvda:";

const DEPLOY_DESCRIPTION = /^a11y-deploy:(put-back|trial):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)(?::([\w.-]+(?:,[\w.-]+)*))?$/;
export const BOX_NAME = /^[\w.-]+$/;

/** No spaces or quotes, so it is safe in the shell command that starts the unit. */
export function deployDescription({ trial, startedAt, boxes, ownNvda }: DeployMark & { ownNvda?: boolean }): string {
  const unsafe = (boxes ?? []).filter((box) => !BOX_NAME.test(box));
  if (unsafe.length) throw new Error(`not a box name: ${unsafe.join(" ")}`);
  const kind = ownNvda ? OWN_NVDA_DESCRIPTION : `a11y-deploy:${trial ? "trial" : "put-back"}:`;
  return `${kind}${startedAt}${boxes?.length ? `:${boxes.join(",")}` : ""}`;
}

export function parseDeployDescription(text: string): DeployMark | null {
  const match = DEPLOY_DESCRIPTION.exec(text);
  if (!match || Number.isNaN(Date.parse(match[2]!))) return null;
  return { trial: match[1] === "trial", startedAt: match[2]!, ...(match[3] ? { boxes: match[3].split(",") } : {}) };
}

const DEPLOY_UNIT = playUnitName("deploy.yml");
const RUN_ID = /^[a-z0-9-]+$/;
const DEPLOY_UNIT_NAME = /^a11y-fleet-deploy(-[a-z0-9-]+)?(\.service)?$/;

/** The unit of one deploy of named boxes (A11-1094): its own, so that it starts beside another's. */
export function boxDeployUnit(runId: string): string {
  if (!RUN_ID.test(runId)) throw new Error(`not a run id for a unit name: ${runId}`);
  return `${DEPLOY_UNIT}-${runId}`;
}

/** Whether a unit is a deploy's: the one of the whole fleet, or one of named boxes. */
export const isDeployUnit = (unit: string): boolean => DEPLOY_UNIT_NAME.test(unit);

/** Every run that claims boxes, and every fleet run, starts under this ONE lock (A11-1094), so that two starts cannot both find nothing running. */
export const START_LOCK = `/run/${DEPLOY_UNIT}.start.lock`;

/** The record of every deploy run systemd still holds, one block each. The named unit always answers, so no block at all is a failed read. */
export function deployRunsCommand(): string {
  return unitRecordCommand(`${DEPLOY_UNIT} '${DEPLOY_UNIT}-*.service'`);
}

export function parseDeployRuns(text: string): (UnitState & { description: string })[] {
  return text.split(/\n\s*\n/).filter((block) => block.trim() !== "").map(parseUnitRecord);
}

export function playUnitName(chosen: string): string {
  return `a11y-fleet-${chosen.replace(/\.yml$/, "")}`;
}

/** ONE `systemctl show`, so the values come from one reading. A unit that does not exist still answers: `inactive`, with no invocation. */
export function unitStateCommand(unit: string, also: string[] = []): string {
  return `systemctl show ${[...UNIT_PROPERTIES, ...also].map((name) => `-p ${name}`).join(" ")} ${unit} 2>/dev/null || true`;
}

/** The state and the description, from one reading. */
export function unitRecordCommand(unit: string): string {
  return unitStateCommand(unit, ["Description"]);
}

function propertiesOf(text: string): (name: string) => string {
  const values = new Map(text.split("\n").map((line) => {
    const equals = line.indexOf("=");
    return [line.slice(0, equals), line.slice(equals + 1).trim()] as const;
  }));
  return (name) => values.get(name) ?? "";
}

export function parseUnitRecord(text: string): UnitState & { description: string } {
  return { ...parseUnitState(text), description: propertiesOf(text)("Description") };
}

export function parseUnitState(text: string): UnitState {
  const value = propertiesOf(text);
  return { invocation: value("InvocationID"), active: value("ActiveState"), sub: value("SubState"),
    status: value("ExecMainStatus"), since: value("ExecMainStartTimestamp") };
}

/**
 * Which journal to read: THIS invocation when systemd knows one, the whole unit otherwise.
 *
 * A pure function so the choice can be tested without a control plane. The id is 32 hex characters from
 * `systemctl show`; anything else is refused rather than interpolated into a remote shell command, on the
 * machine that holds the fleet SSH key — the same rule `validRef` follows and for the same reason.
 */
export function journalScope(unit: string, invocation: string): string {
  return /^[0-9a-f]{32}$/.test(invocation) ? `_SYSTEMD_INVOCATION_ID=${invocation}` : `-u ${unit}`;
}

export function journalCommand(unit: string, invocation: string): string {
  return `journalctl ${journalScope(unit, invocation)} --no-pager -o cat 2>/dev/null || true`;
}

/** A stopping unit is still in progress: ansible is running until it has gone. `active (exited)`, `failed` and `inactive` are ended. */
export function isInProgress({ active, sub }: Pick<UnitState, "active" | "sub">): boolean {
  return IN_PROGRESS_ACTIVE_STATES.includes(active) || sub === "running";
}

/**
 * The start, under one `flock` per unit: read the state again, refuse a run in progress, and only then stop the ended unit and start.
 * `then` is everything that follows the check. The descriptor form, because `then` already carries quoted JSON.
 */
export function guardedStart({ unit, then, lock = `/run/${unit}.start.lock`, check }: { unit: string; then: string; lock?: string; check?: string }): string {
  const running = [...IN_PROGRESS_ACTIVE_STATES.map((state) => `*ActiveState=${state}*`), "*SubState=running*"].join("|");
  return `exec 9>${lock} || exit 1; flock 9 || exit 1; `
    + `state=$(systemctl show -p ActiveState -p SubState ${unit} 2>/dev/null); `
    // The running states first; an answer with no ActiveState is one that could not be read, and could not ask is not may proceed.
    + `case "$state" in ${running}) exit ${PLAY_RUNNING_EXIT_CODE};; *ActiveState=?*) ;; *) exit ${PLAY_UNREADABLE_EXIT_CODE};; esac; `
    + (check ? `${check} || exit $?; ` : "")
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

/** The command that ends a hung play (A11-1248, `ansible/fleet-stop.yml`), less the unit: it takes one exact unit name. */
export const STOP_PLAY_COMMAND = "pnpm run fleet:stop -e unit=";

/** The early refusal (no `atStart`), and the start's own. */
export function runningRefusal({ chosen, unit, since, atStart }: { chosen: string; unit: string; since: string; atStart?: { locked: boolean } }): string {
  const did = atStart ? doneBeforeStart(atStart.locked) : "This command changed nothing.";
  return `REFUSING ${chosen}: it is already running as ${unit}${since ? `, since ${since}` : ""}. ${did}\n`
    + `  Watch it on the control plane with: journalctl -fu ${unit}\n  If it is hung, stop it with: ${STOP_PLAY_COMMAND}${unit}\n  Run this command again once it has ended.`;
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

/** The follow could not read the unit for its whole budget. It says nothing about whether the play still runs, because nobody read that. */
export function unreadFollowMessage({ unit, host, since, advice }: { unit: string; host: string; since: number; advice: string }): string {
  return `\n  gave up watching ${unit}: the control plane could not be read since ${new Date(since).toISOString()}. The play was not stopped `
    + `and may have finished. Check it with: ssh root@${host} 'systemctl status ${unit}'\n${advice}`;
}
