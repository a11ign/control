// @ts-check
/**
 * A worker idle five minutes powers itself off -- never mid-capture. #2656. (It does not check
 * `Fleet-hold-until:` -- #2737, see below.)
 *
 *     npm run fleet:auto-off                # report only: prints off/keep + reason, powers nothing off
 *     npm run fleet:auto-off -- --apply      # for every worker decided `off`, dispatch sleep.yml at it
 *
 * ## Where this runs, and why it needs no SSH
 *
 * ON THE CONTROL PLANE ITSELF, as the systemd timer `auto-off-schedule.yml` installs (live since #2734,
 * with `--apply` in its unit since #2784). `fleet-playbook.ts` cannot be reused for the dispatch half -- its whole job is to SSH
 * INTO the control plane from an operator machine that holds `A11Y_PVE_KEY`, and a timer already standing
 * on the control plane is not that machine. This file talks to workers the way `sleep.yml` itself does:
 * plain HTTP to `/health`, and `ansible-playbook` invoked LOCALLY, no ssh hop needed because it is already
 * where the fleet SSH key lives.
 *
 * ## The shutdown is `sleep.yml`, reused and not reimplemented (done-when 2)
 *
 * `dispatchShutdown` below shells out to `ansible-playbook sleep.yml -l <worker>` -- the exact playbook
 * `npm run fleet:sleep` runs, untouched. `sleep.yml`'s own busy check re-asks `/health` immediately before
 * the shutdown, so a worker that started a capture in the gap between THIS file's poll and the actual
 * dispatch is still protected by a SECOND, independent read -- not because this file re-derives that
 * safety, but because it never had to.
 *
 * ## The idle-since state file is `fleet-watch.ts`'s own shape, one field over
 *
 * `readState`/`writeState`/`advance` here are the identical pattern `fleet-watch.ts` already proved for
 * "how long has this been true, across a fresh process every tick" -- a first-seen timestamp per worker,
 * dropped the instant the condition clears rather than marked resolved. The one difference: a `no-answer`
 * probe RESETS the streak here (see `advance`'s own comment), where `fleet-watch.ts` never has to make
 * that call because its own probe (`fleetStatus`) never returns "unknown".
 *
 * ## `Fleet-hold-until:` does NOT gate this file (ceo's ruling on #2726/#2728, #2737)
 *
 * This file used to read `Fleet-hold-until:` before deciding, on the theory that a power cycle mid-hold
 * could strand a multi-round same-build capture sequence the way #1767/#1768 lost their baselines. Re-read
 * against what #1839's hold actually protects: only `fleet:deploy`/`fleet:provision` can change a worker's
 * `codeVersion`/`provisionRevision` stamp, and both already refuse while a hold is active (`fleet-playbook.ts`'s
 * own `enforceSequenceHold`). A power-off/wake cycle changes neither, so the hold read here protected
 * nothing. It also would have needed a durable GitHub credential on the control plane (#2726) purely to
 * answer a question whose answer never mattered -- removed instead of provisioned. The "never mid-capture"
 * guard below is unrelated and unaffected: it is `probeIdle`'s own per-worker `busy` read, re-confirmed by
 * `sleep.yml` itself immediately before any shutdown.
 *
 * ## A worker is powered off only while it has PROVED it comes back (#3227)
 *
 * The idle test says a box is not needed. It says nothing about whether the box can be brought BACK, and
 * auto-off used to remove any worker with a well-formed MAC, so two boxes that never woke on their reserved
 * address were in the pool (worker 4 never appeared on the network, worker 6 woke at another address).
 * The pool's admission is now a proof, written by `fleet-wake.ts` when a worker that was SILENT came up
 * ready on its inventory address after our packets, and dropped by any wake that fails. Without a recent
 * proof the worker is `keep wake-unproven` and named so in every report, so a box that has never proved a
 * wake is a visible to-do and never a silent absence. A fresh checkout holds no proof: nothing is powered
 * off until an operator has put one box through `fleet:sleep` then `fleet:wake`, which is the safe direction.
 * The proof is read per worker, so one box's proof, revocation or shutdown moves no other box's decision.
 *
 * ## It refuses to power anything off when the files it RUNS differ from `main` (#3275, same class as #3269)
 *
 * The timer executes this file from control's own checkout (`/root/control` on the control plane, a11ign#5312), and nothing
 * moves that checkout when `main` moves except the unit's own follow step (a11ign#5306). So a safety property merged to `main`
 * (a wake proof, a busy check) is absent from the program that actually powers boxes off. Under `--apply`, and only
 * when some worker is about to be powered off, `checkAgainstMain` compares this program's own import closure (derived
 * by walking its `import`s, so a new import is covered the day it lands) plus `sleep.yml` and the two unit files
 * against `origin/main`, and `staleCheckoutVerdict` refuses on any difference. NOT all of `packages/control/`: 192
 * first-parent merges touched that in 30 days, the closure 7, and a refusal on the former would idle the timer most days.
 *
 * THE CLOSURE REACHES INTO A LAYER THIS REPOSITORY DOES NOT TRACK (#3845). The files of `packages/worker-fleet` (the wake
 * proof's and the busy check's readers) are laid from `a11ign/screenreader-fleet` (#3504), so `git` has no opinion of them
 * and the comparison above refused on `main` itself for hours. Those files are held to the layer's PIN instead: the tag
 * `origin/main`'s `deploy-pins.json` names (control's own declaration, #5085), which the laid tree's `.layer-ref` must equal
 * (`judgeLaidLayer`). Same tag or refusal, naming the layer; a layer that cannot be read is `cannot-tell`.
 *
 * THE CLOSURE'S OWN FILES ARE CONTROL'S, AND TRACKED. Control is deployed from its own checkout (ADR 0045, Consequence 5), so
 * `git` holds every file of the closure and they are compared by content like any other. The judgement of a control LAID inside the
 * core's checkout (#3914), against a tag the core's manifest pinned for it, is gone with the laid copy: control holds no copy of
 * another repository's declaration (rule 3), and a laid control would now read as differing from `origin/main` and be refused,
 * which is the direction this guard fails in.
 *
 * It fails CLOSED, the only direction auto-off may err in: a failed fetch, an unresolvable `origin/main`, an errored
 * diff or an empty closure each refuse (`CANNOT_TELL` is never `identical`). The fetch moves only the remote-tracking
 * ref, never the working tree, so it cannot race a running play; it is throttled to once a minute by a stamp in the
 * state file, and a failed fetch is a refusal whatever the stamp says, never "reuse the last answer".
 *
 * A refusal is LOUD, because fail-closed that nobody sees is a fleet left powered on for days (#2784): the tick prints
 * `refuse <reason>` on every tick that holds a shutdown back, exits 1 so the oneshot unit shows FAILED in
 * `systemctl --failed` and the journal, and records the refusal in the state file for `fleet-watch.ts`.
 *
 * ## A play in flight is not idle (#3543, from #3524's 19:33Z failure)
 *
 * THE INCIDENT: the 14-box `fleet:provision` of 2026-10-04 woke the boxes at 19:27Z, and this timer, deciding from
 * `/health` `busy` alone, was putting boxes to sleep at `idle-five-minutes` with the play still ahead of them.
 * Worker 2's first provision failed at 19:33:52Z (`Module result deserialization failed`) with its `/health` dead.
 * Likely the cause, not proven for worker 2: nobody read this timer's decision line for that box. A play changes a
 * box's stamp AND needs the box up, and a box waiting its turn in a serial play answers `busy: false` throughout.
 *
 * THE SIGNAL is systemd's own. `fleet-playbook.ts`'s `startPlaybookUnit` runs every play as the transient unit
 * `a11y-fleet-<playbook>` (`systemd-run --remain-after-exit`), so "a play is running" is "such a unit is not
 * finished". WRITTEN by `systemd-run` when the play starts; CLEARED by systemd when ansible exits (`active (exited)`
 * or `failed`), so no session has to remember to clear it. `readPlaysInFlight` reads it with a local `systemctl`
 * and needs no credential, which is why it is not what #2737 removed: that was a GitHub read (`Fleet-hold-until:`)
 * answering a question a power cycle cannot change, and a play can change it.
 *
 * It keeps EVERY box while any play runs, not only the one the play's `-l` names. A limit is an ansible pattern
 * (names, groups, `:` unions, `!` exclusions) that this file would have to evaluate per box, and a wrong answer is a
 * box powered off mid-play. The cost is a box kept up for the length of a play it was not in.
 *
 * A signal that cannot be read keeps the box too (`play-unreadable`) and never reads as "no play": the direction
 * `no-answer` already takes, since a shutdown nobody can undo is the wrong default.
 *
 * THE IDLE CLOCK DOES NOT RESTART when the play ends. `advance` keeps counting a box probed `idle` through the play,
 * so a box that sat idle for the whole play is off one tick after it ends. Deliberate: the box WAS idle, and a
 * restart needs a second ledger for a grace nobody asked for. An operator who wants the box next wakes it
 * with `fleet:wake`, as for any idle box.
 *
 * `tick`'s default reads "no play", as `batchQueued`'s default reads `false`, so a test needs no systemd.
 * `main()` passes the real reader and `fleet-auto-off.test.ts` pins that it does.
 *
 * ## `batchQueued` and `leasePending` come from the lease ledger (A11-244)
 *
 * Done-when 1 names them as keep reasons a pure function must carry. They were an honest gap until the fleet's lease ledger (`src/fleet-leases/`): `main()` now
 * reads it once per tick. `leasePending` is per box: the box is under a live `capture` or `maintain` lease, or a queued waiter named it. `batchQueued` is true
 * while a waiter asked for "any N" or every ready box, because such a job may wake and use any box. A ledger that cannot be read books every box.
 *
 * The decision above is a reading of a moment ago, and a job may be granted the box before the shutdown reaches it. So before `--apply` dispatches `sleep.yml`
 * at a box, it takes a non-queueing exclusive `maintain` lease on it, and lets it go when the dispatch returns. A lease it cannot take keeps the box as
 * `lease-pending`. `tick` without a `booking` reads neither signal, as before, so a test needs no ledger.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sandboxGitEnv } from "./git-safe-env.ts";
import { requestJson } from "./worker-fleet-carried.ts";
import { layerDeclaration, layerOwning } from "./layer-checkouts.ts";
import { parseDeployPins, pinnedTag } from "./layer-pins.ts";
import { refuseUnknownFlags } from "./worker-fleet-carried.ts";
import { inventoryHosts } from "./fleet-discover.ts";
import { inventoryPathFor } from "./control-plane-fleet.ts";
import { magicPacket, readWakeProof, DEFAULT_PROOF_PATH, PROOF_WINDOW_MS } from "./fleet-wake.ts";
import { recordCaptures, DEFAULT_CAPTURES_STATE_PATH } from "./fleet-watch.ts";
import { readFleetLock } from "./fleet-lock.ts";
import { isDeployUnit } from "./fleet-play-unit.ts";
import { BOX_WATCH_PATH, healthOf, recordBoxAnswers } from "./fleet-figures/box-watch.ts";
import type { BoxHealth } from "./fleet-figures/box-watch.ts";
import { booksBox } from "./fleet-figures/leased.ts";
import { writeJsonAtomic } from "./fleet-jobs/store.ts";
import { AWAITED_MARKER, bookShutdown, ledgerOnThisHost, signalsOf } from "./fleet-leases/booking.ts";
import type { ShutdownLease, Signals } from "./fleet-leases/booking.ts";
import type { FleetLockState } from "./fleet-lock.ts";
export type ProofTransport = import("./fleet-wake.ts").ProofTransport;

refuseUnknownFlags(["--apply"], { entry: import.meta.url, command: "npm run fleet:auto-off" });

const MS_PER_MINUTE = 60_000;

/** Chairman's constraint via `ceo`, 2026-09-26: idle five minutes, not sooner. */
export const IDLE_THRESHOLD_MS = 5 * MS_PER_MINUTE;

const PORT = 8765;

/**
 * THE PER-PROBE TIMEOUT, WITH ITS READING (done-when 7.2) -- this row's OWN derivation, agreeing with
 * `fleet-wake.ts`'s `HEALTH_TIMEOUT_MS` on the READING rather than copying the number by assumption.
 *
 * `orchestrator`'s #2671, read on the real fleet: `/health` is slow on the FIRST request after 5 s idle,
 * not after a minute -- the worker rebuilds its environment block with two synchronous `powershell.exe`
 * calls once a request arrives more than 5 s after the last one. A scheduled poll is *always* more than
 * 5 s after its predecessor by construction (the timer fires at most once every `POLL_INTERVAL_MS`, far
 * above 5 s), so it is ALWAYS the slow case: 2.80-3.09 s on three boxes, 0.53-0.76 s on twelve. A LOADED
 * box (one that has just stopped a capture) can take up to ~10 s, because the same two calls block the
 * worker's whole event loop for that long. 12 s is that loaded ceiling plus 2 s of headroom -- the same
 * number `fleet-wake.ts` arrived at from the same reading, for the same reason.
 */
export const PROBE_TIMEOUT_MS = 12_000;

/**
 * THE POLL INTERVAL, stated with why it cannot miss a capture (done-when 3). The shortest capture measured
 * anywhere in this repo is 12 s (`sleep.yml`'s own header). A poll every `POLL_INTERVAL_MS` is GUARANTEED
 * to land at least one sample inside any real capture only if the gap between polls is strictly shorter
 * than that 12 s floor -- otherwise a capture that starts and finishes entirely between two polls would
 * never be observed `busy` at all. 10 s clears that with 2 s to spare. (This is a poll cadence, never a
 * cron: `auto-off-schedule.yml`'s `.timer` fires it, matching `.claude/rules/org-routing-and-timers.md`'s
 * "a cron is right only for a WALL-CLOCK event".)
 */
export const POLL_INTERVAL_MS = 10_000;

/** `runs/` in the control plane's own checkout -- gitignored local state, `fleet-watch.ts`'s own home. */
export const DEFAULT_STATE_PATH = "runs/fleet-auto-off-state.json";

const ANSIBLE_DIR = fileURLToPath(new URL("../ansible/", import.meta.url));

/**
 * Does the inventory's `mac:` field for this worker actually accept a magic packet? "Has a MAC" means
 * accepted by `magicPacket()` (12 hex digits once separators are stripped), never merely a non-empty
 * string (#2655/#2656 chairman's constraint via `ceo`, 2026-09-26).
 */
export function hasWakeableMac(mac: string | null | undefined): boolean {
  if (!mac) return false;
  try { magicPacket(mac); return true; } catch { return false; }
}

export type Vitals = { captures?: number, uptimeMinutes?: number };
export type IdleProbe = ({ outcome: "idle" } | { outcome: "busy" }) & Vitals & { health?: BoxHealth } | { outcome: "no-answer", detail: string };
/**
 * WHAT ONE `/health` PROBE CAN SAY FOR THE PURPOSE OF AUTO-OFF -- a NARROWER question than
 * `fleet-wake.ts`'s `probeWorker` (which asks about readiness, not idleness), because "busy" is the only
 * field this row cares about (done-when 7.1). A response that answers but cannot be read -- non-OK, or a
 * `busy` field that is not a plain boolean -- is folded into `no-answer`: it is "answered but unreadable",
 * which done-when 7.1 says must `keep`, exactly as a true timeout does.
 *
 * An answered probe also carries the worker's `vitals.captures` and `vitals.uptimeMinutes` when it reports
 * them, because this poll is the one that sees the worker's LAST reading before the power-off (#3208).
 */

const finiteNumber = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** @param {any} json a `/health` body */
function vitalsOf(json: { vitals?: { captures?: unknown; uptimeMinutes?: unknown } } | undefined): Vitals {
  const captures = finiteNumber(json?.vitals?.captures);
  const uptimeMinutes = finiteNumber(json?.vitals?.uptimeMinutes);
  return {
    ...(captures === undefined ? {} : { captures }),
    ...(uptimeMinutes === undefined ? {} : { uptimeMinutes }),
  };
}

/** @param {string} url the worker's base URL */
export async function probeIdle(url: string, { timeoutMs = PROBE_TIMEOUT_MS, request = requestJson, now = Date.now }: { timeoutMs?: number; request?: typeof requestJson; now?: () => number; } = {}): Promise<IdleProbe> {
  const sentAt = now();
  let response;
  try {
    response = await request(`${url}/health`, { timeoutMs });
  } catch (error) {
    const { code, message } = (error as NodeJS.ErrnoException);
    return { outcome: "no-answer", detail: `${code ? `${code}: ` : ""}${message}` };
  }
  if (!response.ok) return { outcome: "no-answer", detail: `/health answered HTTP ${response.status}` };
  const health = healthOf(response.json, { sentAt, receivedAt: now() });
  const read = { ...vitalsOf(response.json), ...(health ? { health } : {}) };
  if (response.json?.busy === true) return { outcome: "busy", ...read };
  if (response.json?.busy === false) return { outcome: "idle", ...read };
  return { outcome: "no-answer", detail: "/health answered without a boolean `busy`" };
}

export type SinceState = Record<string, number>;

/** why a shutdown was held back, `at` the tick that last said so (seconds old for as long as it stands) and `since` the FIRST tick of the unbroken run, which is the only one of the two that can date a standing refusal (#3859). Absent on a record written before the field existed. */
export type Refusal = { reason: string, detail: string, at: number, since?: number };
export type AutoOffState = { idleSince: SinceState, shutdownRequestedAt: SinceState, fetchedAt: number | null, refusal: Refusal | null };

const recordOf = (value: unknown): Record<string, number> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, number>) : {});

/**
 * A recorded refusal, with `since` kept only when it is a time: a string there would otherwise be carried forward and
 * read as a date by whoever ages the refusal.
 */
function readRefusal(recorded: unknown): Refusal | null {
  const refusal = recorded as (Partial<Refusal> & { since?: unknown }) | null | undefined;
  if (!refusal || typeof refusal.reason !== "string") return null;
  const { since, ...rest } = refusal;
  const time = finiteNumber(since);
  return (time === undefined ? rest : { ...rest, since: time }) as Refusal;
}

/**
 * The persisted state: idle-since, shutdown-requested-at, when `origin/main` was last fetched, and the refusal the
 * last tick made (#3275). Missing or corrupt reads as EMPTY, never a crash -- `fleet-watch.ts`'s own rule, one file
 * over: a tick must not take itself down over its own bookkeeping. An empty `fetchedAt` only costs a fetch.
 */
export function readState(path: string, read: (path: string, encoding: "utf8") => string = readFileSync): AutoOffState {
  try {
    const parsed = JSON.parse(read(path, "utf8"));
    return {
      idleSince: recordOf(parsed?.idleSince),
      shutdownRequestedAt: recordOf(parsed?.shutdownRequestedAt),
      fetchedAt: finiteNumber(parsed?.fetchedAt) ?? null,
      refusal: readRefusal(parsed?.refusal),
    };
  } catch {
    return { idleSince: {}, shutdownRequestedAt: {}, fetchedAt: null, refusal: null };
  }
}

/** Written whole and renamed into place: a reader that caught half a file would take every stamp as unread (A11-1118). */
export function writeState(path: string, state: Partial<AutoOffState> & { idleSince: SinceState; shutdownRequestedAt: SinceState; }, write?: (path: string, data: string) => void) {
  if (write) write(path, `${JSON.stringify(state, null, 2)}\n`);
  else writeJsonAtomic(path, state);
}

/**
 * The idle-since ledger, one tick on. A worker probed `idle` keeps its EXISTING first-idle timestamp, or
 * gets `now` if this is the first idle tick since it was last busy or unreadable. A worker probed `busy`
 * is dropped (the streak ends the instant it clears -- `fleet-watch.ts`'s own choice, one condition over).
 *
 * A worker probed `no-answer` is ALSO dropped -- done-when 7.3's own question, decided RESET rather than
 * HOLD: a worker mid-capture is plausibly the one slow to answer (`#2671`: the same synchronous calls that
 * make a probe slow also block the worker's whole event loop, so a box doing real work can miss a `busy`
 * answer and simply not answer at all). Holding the old idle-since across a no-answer would let that
 * capture's own duration count as CONFIRMED idle time the moment the worker answers again -- exactly the
 * miss done-when 7.3 warns against. Resetting costs one full re-accumulation of `IDLE_THRESHOLD_MS` after
 * every blip; that is the safe direction, the same "cost of generosity" shape `fleet-wake.ts`'s own
 * `HEALTH_TIMEOUT_MS` comment argues from.
 */
export function advance(probes: { name: string; outcome: string; }[], previous: SinceState, now: number): SinceState {
  const next: SinceState = {};
  for (const probe of probes) {
    if (probe.outcome !== "idle") continue;
    next[probe.name] = previous[probe.name] ?? now;
  }
  return next;
}

/**
 * The shutdown-requested-at ledger, one tick on. A dispatch (`main`, under `--apply`) stamps `now` the
 * moment it asks `sleep.yml` to act; that stamp is KEPT across every tick the worker stays silent
 * afterwards (the expected shape of a box actually going down), and DROPPED the moment the worker answers
 * again -- `idle` (the shutdown never actually happened, or the box came back) or `busy` (a capture raced
 * the shutdown and `sleep.yml`'s own refusal won, which is the whole point of done-when 2).
 */
export function advanceShutdownRequested(probes: { name: string; outcome: string; }[], previous: SinceState): SinceState {
  const next: SinceState = {};
  for (const probe of probes) {
    if (probe.outcome === "no-answer" && previous[probe.name] !== undefined) next[probe.name] = previous[probe.name];
  }
  return next;
}

export type DecisionInput = { name: string, hasMac: boolean, probe: "idle" | "busy" | "no-answer", idleSince: number | null, shutdownRequestedAt: number | null, wakeProvenAt: number | null, batchQueued: boolean, leasePending: boolean, playInFlight?: PlayReading, fleetLock?: FleetLockState, };
export type Decision = { action: "off" | "keep", reason: string };
export type ProofReading = { standing: ReturnType<typeof proofStanding>, provenAt: number | null };

const MS_PER_HOUR = 60 * MS_PER_MINUTE;

export type PlayReading = "none" | "running" | "unreadable";
/**
 * Is a play running on the control plane? `unreadable` is its own answer and never "none" (#3543). Absent on a
 * `DecisionInput` means the caller did not ask: `tick` always supplies it, and `main` supplies the real reader.
 */

/**
 * ## A held fleet lock is not idle either (#5014, #4405 item 2)
 *
 * `play-in-flight` is the unit's state, and a run that FAILS is `finished` to it: five idle minutes later the boxes are
 * off before the next attempt of the same operation. `fleet:deploy`, `fleet:provision` and `fleet:patch` therefore take
 * the fleet lock (`fleet-lock.ts`, `runs/fleet-lock.json` on the control plane) and, when their unit ends, shorten it to
 * a grace rather than clear it. This file KEEPS every box (`fleet-lock-held`) while it is held, and IGNORES one past its
 * `expiresAt` -- the operation's longest run -- so a crashed run cannot keep the fleet awake for ever. An unreadable one
 * keeps (`fleet-lock-unreadable`), as `play-unreadable` does. It narrows #2737 and does not reverse it: this file still
 * does not read `Fleet-hold-until:`, because the lock is written by the operation itself and a hold is a sentence.
 * Like the play signal, `tick`'s default is `none` and `main()` passes the real reader (`fleet-auto-off.test.ts` pins it).
 * **To revert:** drop `fleetLock: readFleetLock` from `main()`'s `tick` call; the decision then reads as it did.
 */

/**
 * The playbooks `fleet-playbook.ts` can start, and ONLY those, by the name its unit carries: its `PLAYBOOKS` minus the
 * `.yml`, which is how `startPlaybookUnit` builds `a11y-fleet-<name>`. `PLAYBOOKS`, enforced at `parseArgs`, is the whole
 * set of names it can turn into a unit. Not every `ansible/*.yml`: a file there that the launcher cannot start
 * (`provision.yml`, `lab-job.yml`) is no play, and counting it would let a stale or unrelated `a11y-fleet-*` unit keep
 * every worker powered on. A copy rather than an import, because importing the launcher runs its CLI;
 * `fleet-auto-off.test.ts` pins this list equal to the launcher's own, so a playbook added there fails here. Stems and
 * not file names: `protocol-guard.test.ts` counts a source that says `ansible-playbook` and the deploy playbook's file
 * name as a path that SHIPS worker code, and this file only reads a unit's state.
 */
export const LAUNCHABLE_PLAYBOOK_NAMES = ["deploy", "sleep", "provision-role", "recover", "inventory-install",
  "control-host-install", "os-rollback", "collect-logs", "patch", "freeze", "freeze-proof", "display-power", "own-nvda"];

/** Each launchable playbook's unit, `a11y-fleet-<name>.service`. */
const playbookUnits = (): string[] => LAUNCHABLE_PLAYBOOK_NAMES.map((name) => `a11y-fleet-${name}.service`);

/**
 * A play unit is finished when systemd says so: `failed`, `inactive`, or `active (exited)` -- what
 * `--remain-after-exit` leaves behind. Anything else, including a sub-state this file has not seen, is a play still
 * going: unknown reads as running because the other reading powers a box off mid-play.
 */
const playFinished = ({ active, sub }: { active: string; sub: string; }) => active === "failed" || active === "inactive" || (active === "active" && sub === "exited");

/**
 * Read the play signal (#3543): the `a11y-fleet-<playbook>` units on this host, via `systemctl list-units`. Pure over
 * `run`, so a test supplies systemd's answer. The tick's own unit `a11y-fleet-auto-off.service` is running whenever
 * this runs and is not a playbook's unit, so only the units of `LAUNCHABLE_PLAYBOOK_NAMES` are counted, and every deploy's own unit (A11-1094),
 * whose name ends in a run id.
 */
export function readPlaysInFlight({ run = spawnSync, units = playbookUnits() }: { run?: typeof spawnSync; units?: string[]; } = {}): { reading: PlayReading; detail: string; } {
  const result = run("systemctl", ["list-units", "--all", "--type=service", "--no-pager", "--output=json", "a11y-fleet-*.service"],
    { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    return { reading: "unreadable", detail: `systemctl list-units ${result.error ? result.error.message : `exited ${result.status}`}` };
  }
  let listed;
  try {
    listed = JSON.parse(result.stdout);
  } catch (cause) {
    return { reading: "unreadable", detail: `systemctl list-units did not answer JSON (${(cause as Error).message})` };
  }
  if (!Array.isArray(listed) || listed.some((u) => typeof u?.unit !== "string" || typeof u?.active !== "string" || typeof u?.sub !== "string")) {
    return { reading: "unreadable", detail: "systemctl list-units answered JSON without unit/active/sub on every row" };
  }
  const running = listed.filter((u) => (units.includes(u.unit) || isDeployUnit(u.unit)) && !playFinished(u)).map((u) => u.unit);
  return running.length ? { reading: "running", detail: running.join(", ") } : { reading: "none", detail: "" };
}

/**
 * How long before a proof lapses it is named. Renewal is a human-run cycle on a calendar (#3308), so the warning
 * has to reach a person while they can still act: two days means a lapse landing on a weekend is first named on the
 * Thursday before it. A judgment, not a derived number -- against a seven-day window it keeps a proof quiet for five
 * days of seven, and a shorter lead would let a lapse arrive before anyone had a working day to renew it.
 */
export const LAPSE_WARNING_MS = 48 * MS_PER_HOUR;

/**
 * THE ONE DEFINITION OF "RECENT" (#3309). `proven` is a proof inside `PROOF_WINDOW_MS` that is more than
 * `LAPSE_WARNING_MS` from lapsing, `lapsing` one that lapses within it (still a valid proof), `lapsed` one older than
 * the window, `never` no proof at all. A proof stamped in the future is a clock fault and is `never`, not `proven`:
 * the answer to "can it be brought back" is never guessed in the direction of powering off. The window's last
 * millisecond is still a proof, so `lapsed` begins one past `PROOF_WINDOW_MS`.
 */
export function proofStanding(provenAt: number | null, now: number): "proven" | "lapsing" | "lapsed" | "never" {
  if (provenAt === null || provenAt > now) return "never";
  const age = now - provenAt;
  if (age > PROOF_WINDOW_MS) return "lapsed";
  return age > PROOF_WINDOW_MS - LAPSE_WARNING_MS ? "lapsing" : "proven";
}

/** Did this worker prove a wake inside `PROOF_WINDOW_MS`? Both `proven` and `lapsing` are proofs. */
function hasRecentWakeProof(provenAt: number | null, now: number): boolean {
  const standing = proofStanding(provenAt, now);
  return standing === "proven" || standing === "lapsing";
}

/**
 * THE DECISION, PURE (done-when 1). Given every named input, `off` or `keep` and exactly one reason.
 * Order matters only in that each `if` is a strictly narrower question than the last is not required --
 * every branch is independently reachable and independently tested, positive and negative.
 */
export function autoOffDecision(input: DecisionInput, now: number, idleThresholdMs: number = IDLE_THRESHOLD_MS): Decision {
  if (!input.hasMac) return { action: "keep", reason: "no-mac" };
  if (!hasRecentWakeProof(input.wakeProvenAt, now)) return { action: "keep", reason: "wake-unproven" };
  if (input.shutdownRequestedAt !== null) return { action: "keep", reason: "already-off" };
  if (input.playInFlight === "running") return { action: "keep", reason: "play-in-flight" };
  if (input.playInFlight === "unreadable") return { action: "keep", reason: "play-unreadable" };
  // #5014: a `stale` lock is IGNORED -- its operation's longest run has passed, and a crashed run must not keep the fleet awake for ever.
  if (input.fleetLock === "held") return { action: "keep", reason: "fleet-lock-held" };
  if (input.fleetLock === "unreadable") return { action: "keep", reason: "fleet-lock-unreadable" };
  if (input.probe === "no-answer") return { action: "keep", reason: "no-answer" };
  if (input.probe === "busy") return { action: "keep", reason: "busy" };
  if (input.batchQueued) return { action: "keep", reason: "batch-queued" };
  if (input.leasePending) return { action: "keep", reason: "lease-pending" };
  if (input.idleSince === null) return { action: "keep", reason: "idle-since-unknown" };
  if (now - input.idleSince < idleThresholdMs) return { action: "keep", reason: "not-yet-five-minutes" };
  return { action: "off", reason: "idle-five-minutes" };
}

/**
 * What `sleep.yml` runs, with the box's name after it, directly before the shutdown: does a queued job want this box (A11-834)? Run by the node and loader
 * that run this file, since the control plane's `node` needs the loader to read TypeScript.
 */
const AWAITED_COMMAND = [process.execPath, ...process.execArgv, fileURLToPath(new URL("./fleet-leases/awaited.ts", import.meta.url))];

/**
 * THE SHUTDOWN, going through `sleep.yml` -- REUSED, NOT REIMPLEMENTED (done-when 2). `sleep.yml` itself
 * re-asks `/health` for `busy` immediately before the shutdown, so this file's own poll -- which could be
 * `POLL_INTERVAL_MS` stale by the time this runs -- is never the last word.
 *
 * No ssh hop: this runs where the fleet SSH key already lives (the control plane), so `ansible-playbook`
 * is invoked LOCALLY, exactly as a human typing `sleep.yml`'s own header comment would.
 */
export function dispatchShutdown(name: string, { run = spawnSync }: { run?: typeof spawnSync; } = {}): { status: number | null; log: string; } {
  const asking = JSON.stringify({ a11y_awaited_command: AWAITED_COMMAND });
  const result = run("ansible-playbook", [`${ANSIBLE_DIR}sleep.yml`, "-l", name, "-e", asking], {
    env: { ...process.env, ANSIBLE_CONFIG: `${ANSIBLE_DIR}ansible.cfg` },
    encoding: "utf8",
  });
  // `result.error` is `spawnSync`'s OWN signal that the process never ran at all (ENOENT when
  // `ansible-playbook` is not on PATH, the #2725 defect) -- folded into `log` here because it is the
  // only field the caller reads, and a dropped `error` is exactly how that defect went silent before.
  const errorDetail = result.error ? `${result.error.message}\n` : "";
  return { status: result.status, log: `${errorDetail}${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/**
 * The files this program RUNS, repo-relative: `entry` and everything reachable from it by a relative `import`,
 * `export … from` or `import("…")`. Derived rather than listed, so an import added tomorrow is compared tomorrow.
 * Bare specifiers (`node:`, packages) are not followed: they are not files of this checkout. A file that cannot be
 * read throws, which the caller turns into `CANNOT_TELL`.
 *
 * @param {string} entry repo-relative path
 * @param {(path: string) => string} readSource repo-relative path in, file text out
 * @returns {string[]} sorted
 */
export function importClosure(entry: string, readSource: (path: string) => string): string[] {
  const seen = new Set([entry]);
  const pending = [entry];
  const specifier = /(?:^\s*(?:import|export)\b[^;'"]*?\bfrom\s*|^\s*import\s*|\bimport\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/gm;
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (!/\.m?[jt]s$/.test(file)) continue;
    for (const [, relative] of readSource(file).matchAll(specifier)) {
      const target = posix.join(posix.dirname(file), relative);
      if (seen.has(target)) continue;
      seen.add(target);
      pending.push(target);
    }
  }
  return [...seen].sort();
}

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Repo-relative, derived from where this file is rather than typed, so a move of the package moves the comparison. */
const THIS_FILE = fileURLToPath(import.meta.url).slice(REPO_ROOT.length);

/** Files that decide what a shutdown does but are not imported: the playbook it dispatches and the unit that runs it. */
const RUN_BESIDE_THE_CODE = [
  `${ANSIBLE_DIR.slice(REPO_ROOT.length)}sleep.yml`,
  // Run by the playbook, so no import reaches it.
  "src/fleet-leases/awaited.ts",
  `${ANSIBLE_DIR.slice(REPO_ROOT.length)}files/a11y-fleet-auto-off.service`,
  `${ANSIBLE_DIR.slice(REPO_ROOT.length)}files/a11y-fleet-auto-off.timer`,
];

export const FETCH_THROTTLE_MS = MS_PER_MINUTE;

const FETCH_TIMEOUT_MS = 20_000;

export type Git = (args: string[]) => { status: number | null, stdout: string, stderr: string };

/**
 * THE DECISION, PURE. `differing` is the repo-relative files whose content differs from `origin/main`, or `null`
 * when that could not be established (unresolvable `origin/main`, errored diff, empty closure, a layer that cannot be
 * read): "could not tell" and "identical" never share a value. `why` names what could not be read, when the caller
 * knows. `fetchOk` is whether `origin/main` is known to be at most `FETCH_THROTTLE_MS` old. Only a fresh ref and an
 * empty difference proceed.
 */
export function staleCheckoutVerdict({ differing, fetchOk, why }: { differing: string[] | null; fetchOk: boolean; why?: string; }): { action: "proceed"; } | {
    action: "refuse"; reason: "fetch-failed" | "cannot-tell" | "stale-checkout";
    detail: string;
} {
  if (!fetchOk) return { action: "refuse", reason: "fetch-failed", detail: "`git fetch origin main` did not succeed" };
  if (differing === null) {
    return { action: "refuse", reason: "cannot-tell", detail: why ?? "origin/main could not be compared with the files that run" };
  }
  if (differing.length) {
    return { action: "refuse", reason: "stale-checkout",
      detail: `${differing.length} ${differing.length === 1 ? "file differs" : "files differ"}: ${differing.join(", ")}` };
  }
  return { action: "proceed" };
}

/**
 * Files of `paths` that differ from `origin/main`, in the working tree (what RUNS, not what is committed). A file
 * `git diff` cannot see because the checkout does not track it counts as differing.
 *
 *
 *
 * @returns {string[] | null} `null` when `git` could not say
 */
function filesDifferingFromMain(paths: string[], git: Git): string[] | null {
  // No pathspec makes `git diff` read the WHOLE tree: a closure that is all one layer's files names none of this repository's, and an
  // unrelated difference anywhere in it would refuse a timer whose own files all match their pins.
  if (paths.length === 0) return [];
  const diff = git(["diff", "--name-only", "origin/main", "--", ...paths]);
  const tracked = git(["ls-files", "--", ...paths]);
  if (diff.status !== 0 || tracked.status !== 0) return null;
  const known = new Set(tracked.stdout.split("\n"));
  const untracked = paths.filter((path) => !known.has(path));
  return [...new Set([...diff.stdout.split("\n").filter(Boolean), ...untracked])].sort();
}

/** a separate layer, where this host holds it, and the tag `origin/main`'s `deploy-pins.json` pins it at */
export type LayerAtItsPin = { name: string, dir: string, path: string, tag: string };
export type JudgeLayer = (layer: LayerAtItsPin) => { differing: string[] } | { cannotTell: string };
/** where a layer lives: injectable, so a test stands a layer at a path of its own */
export type Layers = { layerOwning: typeof layerOwning, layerDeclaration: typeof layerDeclaration };

/**
 * A LAYER'S FILES ARE JUDGED AGAINST ITS PIN, NOT AGAINST `origin/main` (#3845). `packages/worker-fleet` is laid from
 * `a11ign/screenreader-fleet` and tracked by no ref here (#3504), so `git ls-files` lists none of it and every checkout, `main`
 * itself included, read as six files differing: the timer refused every tick for hours. Dropping those files from the
 * comparison would blind it to the wake proof and the busy check, which live in them (#3275). What `main` says about a layer is the
 * release its `deploy-pins.json` pins, so that is what the laid tree is held to: same tag or refusal, and a layer that cannot be read
 * is CANNOT_TELL, never "same". The laid copy is the tag's `src/` and nothing else (`scripts/lay-layer.ts`), so equal tags
 * are equal files.
 *
 * Only the laid shape (`.layer-ref` beside `src/`) is judged: a clone at the layer's path holds the layer repository's own
 * layout (`packages/worker-fleet/src` under it), which a sibling-checkout import cannot reach, so it is not a tree that runs.
 */
export function judgeLaidLayer({ name, dir, path, tag }: LayerAtItsPin): ReturnType<JudgeLayer> {
  const refFile = join(dir, ".layer-ref");
  if (existsSync(join(dir, ".git")) || !existsSync(refFile) || !existsSync(join(dir, "src"))) {
    return { cannotTell: `layer ${name} at ${path} is not a laid tree (\`.layer-ref\` beside \`src/\`, no \`.git\`): run \`node scripts/lay-layer.ts ${name}\`` };
  }
  const laid = readFileSync(refFile, "utf8").trim();
  return { differing: laid === tag ? [] : [`${path} (layer ${name} is laid at ${laid}, main pins ${tag})`] };
}

/** The declaration `origin/main` holds: control's own, at its root. */
const PINS_ON_MAIN = "deploy-pins.json";

/** The tag `origin/main` pins a layer at, from `deploy-pins.json` as `origin/main` holds it. */
function pinOnMain({ name, git }: { name: string; git: Git; }): { tag: string; } | { why: string; } {
  const shown = git(["show", `origin/main:${PINS_ON_MAIN}`]);
  if (shown.status !== 0) return { why: `origin/main's ${PINS_ON_MAIN}, which pins the layers, could not be read` };
  const read = parseDeployPins(shown.stdout);
  if ("refusal" in read) return { why: `layer ${name} has no pin on main: ${read.refusal}` };
  const pin = pinnedTag(read.pins, name);
  return "refusal" in pin ? { why: `layer ${name} has no pin on main: ${pin.refusal}` } : pin;
}

/**
 * The comparison with `origin/main`: this checkout's own files by content, each separate layer's files by its pin.
 */
function compareWithMain({ paths, git, judgeLayer, layers }: { paths: string[]; git: Git; judgeLayer: JudgeLayer; layers: Layers; }): { differing: string[] | null; why?: string; } {
  const ofLayer: Map<string, string[]> = new Map();
  const ofCore = paths.filter((path) => {
    const layer = layers.layerOwning(path);
    if (layer !== null) ofLayer.set(layer, [...(ofLayer.get(layer) ?? []), path]);
    return layer === null;
  });
  const differing = filesDifferingFromMain(ofCore, git);
  if (differing === null) return { differing };
  for (const name of ofLayer.keys()) {
    const pin = pinOnMain({ name, git });
    if ("why" in pin) return { differing: null, why: pin.why };
    const { path, dir } = layers.layerDeclaration(name);
    const judged = judgeLayer({ name, dir, path, tag: pin.tag });
    if ("cannotTell" in judged) return { differing: null, why: judged.cannotTell };
    differing.push(...judged.differing);
  }
  return { differing: differing.sort() };
}

const REAL_LAYERS: Layers = { layerOwning, layerDeclaration };

/** Is the checkout this program runs from the same, where it matters, as `origin/main`? */
export function checkAgainstMain({ now, fetchedAt, git, readSource, judgeLayer = judgeLaidLayer, layers = REAL_LAYERS }: { now: number; fetchedAt: number | null; git: Git; readSource: (path: string) => string; judgeLayer?: JudgeLayer; layers?: Layers; }): { verdict: ReturnType<typeof staleCheckoutVerdict>; fetchedAt: number | null; } {
  // A stamp from the future is a clock fault, not a fresh fetch.
  const fresh = fetchedAt !== null && fetchedAt <= now && now - fetchedAt < FETCH_THROTTLE_MS;
  const fetchOk = fresh || git(["fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main"]).status === 0;
  const stamp = fetchOk && !fresh ? now : fetchedAt;
  let compared: { differing: string[] | null; why?: string; } = { differing: null };
  if (fetchOk) {
    try {
      const closure = importClosure(THIS_FILE, readSource);
      // This file imports plenty; a closure of just itself means the walk found nothing, which is not "no differences".
      if (closure.length > 1) compared = compareWithMain({ paths: [...closure, ...RUN_BESIDE_THE_CODE], git, judgeLayer, layers });
    } catch {
      compared = { differing: null };
    }
  }
  return { verdict: staleCheckoutVerdict({ ...compared, fetchOk }), fetchedAt: stamp };
}

const gitInRepo: Git = (args) => {
  const result = spawnSync("git", ["-C", REPO_ROOT, ...args], {
    encoding: "utf8", timeout: FETCH_TIMEOUT_MS, env: sandboxGitEnv(),
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

/** @param {string} path repo-relative */
const readFromRepo = (path: string) => readFileSync(`${REPO_ROOT}${path}`, "utf8");

/** The instant a proof stops counting: the moment it was earned plus `PROOF_WINDOW_MS`, to the second, in UTC. */
const lapseInstant = (provenAt: number) => new Date(provenAt + PROOF_WINDOW_MS).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * What a line says about the worker's proof, beyond the decision (#3309). The decision and its reason are unchanged:
 * `wake-unproven` stays the one reason, and this only says WHICH way it is unproven -- lapsed (and when), or never
 * earned -- so the first sign of a lapse is a line in the report. A proof that still counts but will not for long is
 * named whatever the decision is, since the decision says nothing about the day it stops being `off`-able.
 */
function proofNote(decision: Decision, proof: ProofReading | undefined): string {
  if (!proof || proof.provenAt === null) return decision.reason === "wake-unproven" ? " (never proved)" : "";
  if (proof.standing === "lapsing") return ` (proof lapses ${lapseInstant(proof.provenAt)})`;
  if (decision.reason !== "wake-unproven") return "";
  return proof.standing === "lapsed" ? ` (lapsed ${lapseInstant(proof.provenAt)})` : " (never proved)";
}

/**
 * One line per worker, in the words of what was decided -- `fleet-wake.ts`'s `wakeReportLine` shape,
 * one file over. `no-answer` names the seconds waited (done-when 7.4), read off the probe's own timeout
 * rather than re-measured. `proof` is the worker's wake-proof reading when the caller has one.
 */
export function reportLine(worker: { name: string; host: string; }, decision: Decision, probeTimeoutMs: number = PROBE_TIMEOUT_MS, proof?: ProofReading): string {
  const waited = decision.reason === "no-answer" ? ` (waited ${(probeTimeoutMs / 1000).toFixed(1)}s)` : "";
  return `  ${worker.name.padEnd(16)} ${worker.host.padEnd(15)} ${decision.action.padEnd(4)} ${decision.reason}${waited}${proofNote(decision, proof)}`;
}

/**
 * The footer block naming every worker whose proof is `lapsing` or `lapsed`, each with the one command that renews it
 * (#3309). A proof is earned by a worker that was SILENT coming back, hence sleep then wake of that one worker. Empty
 * when nothing needs renewing; the caller fails the unit on a non-empty one, because a warning that exits 0 is the
 * quiet failure again. A `never` worker is not here: it is a standing to-do the existing footer names, not a deadline.
 */
export function renewalFooter(decisions: { worker: { name: string; }; proof?: ProofReading; }[]): string {
  const due = decisions.filter(({ proof }) => proof && proof.provenAt !== null && (proof.standing === "lapsing" || proof.standing === "lapsed"));
  if (!due.length) return "";
  const lines = due.map(({ worker, proof }) => {
    const when = `${proof?.standing === "lapsed" ? "lapsed" : "lapses"} ${lapseInstant((proof?.provenAt as number))}`;
    return `    ${worker.name} (${when}): pnpm run fleet:sleep -- --limit=${worker.name} && pnpm run fleet:wake -- ${worker.name}`;
  });
  return `\n  wake proof to renew (a lapsing proof still counts; a lapsed one keeps the worker on):\n${lines.join("\n")}\n`;
}

/**
 * Feed what the probes read into the capture ledger `fleet-watch.ts` keeps hourly (#3208). That poll sees a
 * worker only while it is up AT the poll, and this idle auto-off keeps a worker up for its job plus five
 * minutes, so a short job's worker came and went between two polls and its captures vanished with its
 * process. This loop reads every up worker every `POLL_INTERVAL_MS`, so the last reading before a power-off
 * lands here. A worker that answered without `vitals.captures` (or not at all) is no reading and records
 * nothing. Rows are named as `fleet-status.ts` names them, `<name>  <address>`, so the two writers agree
 * on a worker's key whichever of them saw it first.
 *
 * Bookkeeping never takes the tick down: a ledger that cannot be read or written is reported on stderr and
 * the shutdown decisions go on, since a worker left up because of a bad file is a cost, not a safeguard.
 */
function recordProbedCaptures(probes: (IdleProbe & { name: string; host: string; })[], where: { path: string; at: number; read?: typeof readFileSync; write?: typeof writeFileSync; }) {
  const rows = probes.flatMap((probe) => (probe.outcome === "no-answer" || probe.captures === undefined ? [] : [{
    name: probe.name === probe.host ? probe.host : `${probe.name}  ${probe.host}`,
    state: probe.outcome,
    captures: probe.captures,
    uptimeMinutes: probe.uptimeMinutes ?? null,
  }]));
  if (!rows.length) return;
  try {
    recordCaptures(rows, where);
  } catch (cause) {
    process.stderr.write(`fleet-auto-off: the capture ledger was not updated (${where.path}): `
      + `${cause instanceof Error ? cause.message : String(cause)}\n`);
  }
}

/**
 * Hand the box watch (A11-1061) what the probes already read; no box is asked anything more. A box is expected on unless this file switched it off and no
 * lease holds it. Bookkeeping never takes the tick down, as `recordProbedCaptures` does not.
 */
function watchBoxes(probes: (IdleProbe & { name: string; })[], expectedOn: (box: string) => boolean, where: Parameters<typeof recordBoxAnswers>[1]) {
  const answers = probes.map((probe) => ({
    name: probe.name, answered: probe.outcome !== "no-answer", expectedOn: expectedOn(probe.name),
    ...(probe.outcome !== "no-answer" && probe.health ? { health: probe.health } : {}),
  }));
  try {
    recordBoxAnswers(answers, where);
  } catch (cause) {
    process.stderr.write(`fleet-auto-off: the box watch was not updated (${where.path}): ${cause instanceof Error ? cause.message : String(cause)}\n`);
  }
}

/** Whether a box is under a `capture` or `maintain` lease now. A waiter is not a lease, and an unreadable ledger holds none. */
export function leasedOnThisHost(): (box: string) => boolean {
  const read = ledgerOnThisHost((line) => process.stderr.write(`fleet-auto-off: ${line}\n`)).live();
  return (box) => read.ok && booksBox(read.ledger, box);
}

/**
 * One worker's decision input, from what the tick knows about the whole fleet. Every field is read BY NAME,
 * so no worker's proof, idle streak or shutdown stamp can reach another worker's decision (#3227).
 */
function decisionInput(w: { name: string; mac: string | null; }, outcome: string, known: {
        idleSince: SinceState; shutdownRequestedAt: SinceState; wakeProof: Record<string, number>;
        batchQueued: () => boolean; leasePending: (box: string) => boolean; play: PlayReading; fleetLock: FleetLockState;
    }): DecisionInput {
  return {
    name: w.name,
    hasMac: hasWakeableMac(w.mac),
    probe: (outcome as "idle" | "busy" | "no-answer"),
    idleSince: known.idleSince[w.name] ?? null,
    shutdownRequestedAt: known.shutdownRequestedAt[w.name] ?? null,
    wakeProvenAt: known.wakeProof[w.name] ?? null,
    batchQueued: known.batchQueued(),
    leasePending: known.leasePending(w.name),
    playInFlight: known.play,
    fleetLock: known.fleetLock,
  };
}

/** What auto-off needs of the lease ledger: the signals it decides from, and the lease it holds across a shutdown. */
export type Booking = { signals: () => Signals; shutdown: (box: string) => ShutdownLease; };

/** How long the shutdown lease lasts if the dispatch never returns: `sleep.yml` takes a few minutes, and a lease that is not let go frees the box after it. */
export const SHUTDOWN_LEASE_MS = 15 * MS_PER_MINUTE;

export const realBooking = (): Booking => {
  const ledger = ledgerOnThisHost((line) => process.stderr.write(`fleet-auto-off: ${line}\n`));
  const holder = `fleet-auto-off:${new Date().toISOString()}`;
  return { signals: () => signalsOf(ledger), shutdown: (box) => bookShutdown(ledger, box, { holder, ttlMs: SHUTDOWN_LEASE_MS }) };
};

/**
 * Dispatch `sleep.yml` at every worker decided `off`, stamping each success into `shutdownRequestedAt`. With a `booking`, each shutdown is made under a
 * `maintain` lease on its box; a box whose lease cannot be taken is not dispatched and reads `keep lease-pending` in the report that is returned.
 * `stamped` writes the stamps while the lease is still held (A11-1118), so a box is leased or stamped from the start of its shutdown on. A write that
 * fails there is said on stderr and stops no other shutdown: the tick's last write tries again, and fails the tick if it cannot.
 */
function dispatchOff<T extends { worker: { name: string; }; decision: Decision; }>(decisions: T[], { dispatch, shutdownRequestedAt, now, booking, stamped }: {
        dispatch: typeof dispatchShutdown; shutdownRequestedAt: SinceState; now: number; booking?: Booking; stamped: () => void; }): T[] {
  return decisions.map((entry) => {
    const { worker, decision } = entry;
    if (decision.action !== "off") return entry;
    const lease: ShutdownLease = booking?.shutdown(worker.name) ?? { held: true, release: () => {} };
    if (!lease.held) return { ...entry, decision: { action: "keep", reason: "lease-pending" } as Decision };
    try {
      const dispatched = dispatch(worker.name);
      // SURFACE A FAILED DISPATCH (done-when 2) -- before this, a `spawnSync` failure (ENOENT when
      // `ansible-playbook` was not on PATH, #2725) was silently discarded here, so a broken dispatch
      // environment read as an infinite, successful-looking retry instead of a visible error. A failed
      // dispatch never actually reached `sleep.yml`, so it does not stamp `shutdownRequestedAt` either --
      // that field means a shutdown was requested, and none was.
      const awaited = dispatched.status === 0 ? undefined : dispatched.log.split("\n").find((line) => line.includes(AWAITED_MARKER));
      if (awaited !== undefined) {
        process.stderr.write(`fleet-auto-off: ${worker.name} left up: ${awaited.trim()}\n`);
        return { ...entry, decision: { action: "keep", reason: "lease-pending" } as Decision };
      }
      if (dispatched.status !== 0) {
        process.stderr.write(`fleet-auto-off: dispatchShutdown failed for ${worker.name} `
          + `(status=${dispatched.status}): ${dispatched.log}\n`);
      } else {
        shutdownRequestedAt[worker.name] = now;
        try { stamped(); } catch (error) { process.stderr.write(`fleet-auto-off: ${worker.name}'s stamp was not written yet: ${(error as Error).message}\n`); }
      }
    } finally {
      lease.release();
    }
    return entry;
  });
}

/**
 * Hold every shutdown back while this checkout differs from `main` (#3275). Asked only when something is about to be
 * powered off, so an idle fleet costs no fetch; the held workers read `keep <reason>` in the report, which is where an
 * operator looks.
 *
 * `since` is when the refusal BEGAN (#3859): the previous tick's refusal's `since`, or its `at` for a record from before
 * the field, else `now`. Every path that does not refuse returns `refusal: null`, and that ends the run, so a tick that
 * proceeds in between restarts the age with no further code.
 */
function holdBackIfStale<T extends { decision: Decision }>(decisions: T[], { now, fetchedAt, previousRefusal, checkout }: {
        now: number; fetchedAt: number | null; previousRefusal: Refusal | null;
        checkout: (where: { now: number; fetchedAt: number | null; }) => ReturnType<typeof checkAgainstMain>;
    }) {
  if (!decisions.some(({ decision }) => decision.action === "off")) return { decisions, refusal: null, fetchedAt };
  const checked = checkout({ now, fetchedAt });
  if (checked.verdict.action === "proceed") return { decisions, refusal: null, fetchedAt: checked.fetchedAt };
  const { reason, detail } = checked.verdict;
  return {
    decisions: decisions.map(({ decision, ...rest }) => ({
      ...rest, decision: decision.action === "off" ? { action: ("keep" as const), reason } : decision,
    })),
    refusal: { reason, detail, at: now, since: previousRefusal?.since ?? previousRefusal?.at ?? now },
    fetchedAt: checked.fetchedAt,
  };
}

/**
 * The play signal for this tick, read once for the whole fleet. Absent reads `none` (see the header); an unreadable
 * one keeps every box and says why on stderr, since a fleet kept on for a reason nobody can see is the quiet failure.
 */
function askForPlays(read: typeof readPlaysInFlight | undefined): PlayReading {
  const { reading, detail } = read ? read() : { reading: ("none" as const), detail: "" };
  if (reading === "unreadable") process.stderr.write(`fleet-auto-off: the play signal could not be read, every box kept: ${detail}\n`);
  return reading;
}

/**
 * The fleet lock for this tick, read once for the whole fleet (#5014). Absent reads `none`, as the play signal does; an
 * unreadable one keeps every box and says why on stderr (`readFleetLock`'s `log`), for the same reason.
 */
function askForFleetLock(read: typeof readFleetLock | undefined, now: number): FleetLockState {
  if (!read) return "none";
  return read(now, { log: (line) => process.stderr.write(`fleet-auto-off: ${line}; every box kept\n`) }).state;
}

/**
 * The two booking signals `autoOffDecision` takes. With a `booking` (main() passes the real ledger) they are read once, here; without one they DEFAULT FALSE,
 * so a test needs no ledger. A reader a test passes wins.
 */
function bookingReaders(deps: { booking?: Booking; batchQueued?: () => boolean; leasePending?: (box: string) => boolean }): { batchQueued: () => boolean; leasePending: (box: string) => boolean } {
  const signals = deps.booking?.signals();
  return {
    batchQueued: deps.batchQueued ?? (() => signals?.batchQueued ?? false),
    leasePending: deps.leasePending ?? ((box: string) => signals?.leasePending(box) ?? false),
  };
}

/**
 * ONE TICK: probe every worker, advance the state, decide, and (only under `--apply`) dispatch. Every
 * dependency is injectable with a real default, matching `fleet-watch.ts`'s `watch()` shape, so a test
 * drives this without a network, a clock, or a fleet.
 */
export async function tick(deps: {
    workers?: { name: string; host: string; mac: string | null; }[];
    probe?: typeof probeIdle; now?: () => number; statePath?: string; capturesPath?: string; proofPath?: string;
    proofTransport?: ProofTransport; read?: typeof readFileSync; write?: typeof writeFileSync;
    batchQueued?: () => boolean; leasePending?: (box: string) => boolean; booking?: Booking; playsInFlight?: typeof readPlaysInFlight; fleetLock?: typeof readFleetLock;
    apply?: boolean; dispatch?: typeof dispatchShutdown;
    /** Where the box watch is kept (A11-1061). Without one nothing is recorded, so a test needs no file; `main()` passes it. */
    boxWatchPath?: string; leased?: (box: string) => boolean;
    checkout?: (where: { now: number; fetchedAt: number | null; }) => ReturnType<typeof checkAgainstMain>;
} = {}) {
  const workers = deps.workers ?? [];
  const probe = deps.probe ?? probeIdle;
  const now = (deps.now ?? Date.now)();
  const statePath = deps.statePath ?? DEFAULT_STATE_PATH;
  const { batchQueued, leasePending } = bookingReaders(deps);
  const apply = deps.apply ?? false;
  const dispatch = deps.dispatch ?? dispatchShutdown;
  const checkout = deps.checkout
    ?? ((where: { now: number; fetchedAt: number | null; }) => checkAgainstMain({
      ...where, git: gitInRepo, readSource: readFromRepo,
    }));

  const previous = readState(statePath, deps.read);
  // The wake-proof ledger is the CONTROL PLANE's, read through its transport wherever this runs (#3269); an
  // unreadable one reads as empty (every box kept on) and says so on stderr.
  const proofPath = deps.proofPath ?? DEFAULT_PROOF_PATH;
  const wakeProof = readWakeProof(proofPath, deps.proofTransport, (line) => process.stderr.write(`fleet-auto-off:${line}\n`));

  const probes = await Promise.all(workers.map(async (w) => ({
    name: w.name, host: w.host, ...(await probe(`http://${w.host}:${PORT}`)),
  })));

  recordProbedCaptures(probes, { path: deps.capturesPath ?? DEFAULT_CAPTURES_STATE_PATH, at: now, read: deps.read, write: deps.write });

  const idleSince = advance(probes, previous.idleSince, now);
  const shutdownRequestedAt = advanceShutdownRequested(probes, previous.shutdownRequestedAt);
  if (deps.boxWatchPath !== undefined) {
    watchBoxes(probes, (box) => shutdownRequestedAt[box] === undefined || (deps.leased?.(box) ?? false),
      { path: deps.boxWatchPath, now, read: deps.read, write: deps.write });
  }

  const known = { idleSince, shutdownRequestedAt, wakeProof, batchQueued, leasePending, play: askForPlays(deps.playsInFlight),
    fleetLock: askForFleetLock(deps.fleetLock, now) };
  const decided = workers.map((w) => {
    const p = probes.find((probed) => probed.name === w.name);
    const provenAt = wakeProof[w.name] ?? null;
    return {
      worker: w, decision: autoOffDecision(decisionInput(w, p?.outcome ?? "no-answer", known), now),
      proof: { standing: proofStanding(provenAt, now), provenAt },
    };
  });
  const { decisions: held, refusal, fetchedAt } = apply
    ? holdBackIfStale(decided, { now, fetchedAt: previous.fetchedAt, previousRefusal: previous.refusal, checkout })
    : { decisions: decided, refusal: null, fetchedAt: previous.fetchedAt };

  const save = () => writeState(statePath, { idleSince, shutdownRequestedAt, fetchedAt, refusal }, deps.write);
  const decisions = apply ? dispatchOff(held, { dispatch, shutdownRequestedAt, now, booking: deps.booking, stamped: save }) : held;

  save();
  return { decisions, refusal, proofPath };
}

/**
 * Which ledger the decisions above were read against, so a `wake-unproven` can be traced to a file and a host
 * rather than to a checkout nobody knows the cwd of (#3269 done-when 5).
 */
export const ledgerLine = (proofPath: string) => `  wake-proof ledger read: ${proofPath} (on the control plane)\n`;

async function main() {
  const apply = process.argv.includes("--apply");
  const inventory = inventoryPathFor();
  let declared: { name: string; host: string; mac: string | null; }[];
  try {
    declared = inventoryHosts(readFileSync(inventory, "utf8"));
  } catch (error) {
    process.stderr.write("No fleet to consider: inventory.yml could not be read "
      + `(${(error as Error).message}).\n`);
    process.exit(2);
    return;
  }
  if (!declared.length) {
    process.stderr.write("No workers in inventory.yml\n");
    process.exit(2);
    return;
  }

  const { out, failed } = renderReport(await tick({ workers: declared, apply, playsInFlight: readPlaysInFlight, fleetLock: readFleetLock, booking: realBooking(),
    boxWatchPath: BOX_WATCH_PATH, leased: leasedOnThisHost() }), apply);
  process.stdout.write(out);
  if (failed) process.exitCode = 1;
}

/**
 * The whole report, and whether the unit FAILS. Two things fail it, both because a quiet exit 0 would hide them: a
 * `refuse` (every tick that holds a shutdown back says so, since a refusal nobody sees is a fleet left on) and a
 * wake proof that is `lapsing` or `lapsed` (#3309, a deadline that exits 0 is the quiet failure again).
 */
export function renderReport({ decisions, refusal, proofPath }: Awaited<ReturnType<typeof tick>>, apply: boolean): { out: string; failed: boolean; } {
  let out = decisions.map(({ worker, decision, proof }) => `${reportLine(worker, decision, PROBE_TIMEOUT_MS, proof)}\n`).join("");
  out += ledgerLine(proofPath);
  if (refusal) out += `\n  refuse ${refusal.reason} -- ${refusal.detail}\n`;
  const unproven = decisions.filter(({ decision }) => decision.reason === "wake-unproven").map(({ worker }) => worker.name);
  if (unproven.length) {
    out += `\n  kept on for want of a recent wake proof: ${unproven.join(", ")}. A proof is earned by `
      + "`fleet:sleep` then `fleet:wake` of that one worker, answering on its own address.\n";
  }
  const renewals = renewalFooter(decisions);
  out += renewals;
  out += refusal
    ? "\n  --apply: NOTHING was dispatched; the checkout this runs from is not main's (see `refuse` above).\n"
    : apply
    ? "\n  --apply: every `off` above was just dispatched to sleep.yml.\n"
    : "\n  report only: nothing was powered off. Pass --apply to actually dispatch a shutdown.\n";
  return { out, failed: refusal !== null || renewals !== "" };
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) await main();
