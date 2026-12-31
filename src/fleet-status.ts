// @ts-check
/**
 * What is every worker doing, right now?
 *
 *     npm run fleet:status
 *     npm run fleet:status -- --json
 *
 * ## Why this exists
 *
 * The request that started this was "switch to webhooks instead of polling for status". The efficiency
 * half of that premise does not survive measurement — a full corpus run makes about THREE worker requests
 * per case, two of them the captures themselves — but the half underneath it is exactly right:
 * **you cannot see what your boxes are doing.**
 *
 * The RATE is what this comment states, because the rate is the durable part. It used to quote the
 * PRODUCT, "~3,192 worker requests in four hours", and that was the rate times a 1,061-case corpus
 * (2026-07-26) on a three-worker fleet; both inputs moved and the product went stale without the sentence
 * looking wrong (#2155). Three per case is recovered from that figure rather than newly measured —
 * 3,192/1,061 is 3.01, and its own "two thirds are the captures" is 2,122/3,192. At the manifest's
 * 1,715 cases, read 2026-09-23T14:26Z, three per case is ~5,100 requests; the wall-clock is not
 * re-derived here at all, because the fleet's size is not something this file can read. `capture-status.mjs` prints one
 * `worker:` line and probes that one worker, even for a twelve-machine pool.
 *
 * So: this IS polling, and calling it anything else would be dishonest. What makes it cheap is that it
 * polls only when a human asks, and that both endpoints it reads are already deployed.
 *
 * ## `/progress` was already there, consumed by nothing
 *
 * Every worker has served `GET /progress` since the day a capture that hung for five minutes could only
 * tell you that it had died. It exposes the in-flight capture's URL, elapsed time and phase marks — free
 * visibility, already on every box, read by no code anywhere in this repo until now. That is why this
 * command needs no worker-side change and therefore no redeploy.
 *
 * ## The questions it answers that a per-worker curl cannot
 *
 * - **Which box is degrading?** `assessWorker` judges on the RECOVERY RATE, not failures, because the
 *   worker's own retry absorbs faults and `failures` stays 0 while a guest runs at three times the cost
 *   of its neighbours.
 * - **Is every box on the manifest?** (A11-205) `driftOf` compares each box's Windows build, Edge, NVDA and worker code with `deploy-pins.json`, the one
 *   place the fleet's versions are written, and names the box, the field, what it has and what the manifest wants. Comparing boxes only with each other
 *   reads a fleet that drifted together as clean.
 * - **Are these boxes still interchangeable?** `fleetConsistency` compares the fields that are in the
 *   CAPTURE CACHE KEY. A split fleet does not error; it just stops hitting the cache, "which reads as
 *   ordinary churn rather than as a split fleet".
 * - **Is a box that does not answer on the network at all?** (#1298) The control plane's neighbour table
 *   says OFF THE NETWORK, ON THE NETWORK, or that it cannot tell -- printed before the table, because a
 *   loose cable and a dead worker look identical from the capture port.
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// MOVED here from packages/worker-fleet/src 2026-09-06 (architecture audit §3.2): this file has zero
// cross-package dependents, so keeping it in the published worker-fleet package while it reads control's
// own inventory was the cycle with nothing on the other side to justify it. `fleet-env.mjs` stays in
// worker-fleet -- published bins (doctor.mjs, check-worker-code.mjs) depend on it -- so these imports
// cross the boundary the SANCTIONED way, relative, exactly like `fleet-playbook.ts` and `lab-job.ts`
// already do. a11ign#5184: THIS file's own imports are the exception, carried in worker-fleet-carried.ts, because
// `fleet-wake` reaches it and the lab loads `fleet-wake` from a checkout with no `../../worker-fleet`.
import { requestJson, configuredWorkers, assessWorker, fleetConsistency, describeMismatches, describeReportedOnly, refuseUnknownFlags }
  from "./worker-fleet-carried.ts";
import { requireControlPlaneHost, requireControlPlaneKey } from "./control-plane-host.ts";
import { readControlPlaneFleet } from "./control-plane-fleet.ts";
import type { FleetWorker } from "./control-plane-fleet.ts";
import { parkedLines } from "./fleet-parked.ts";
import { anyToWake, doNotWakeLines } from "./fleet-deploy-runs/gate-boxes.ts";
// A11-1108: a box our own idle power-off switched off is asleep, not off the network.
import { asleepLine, asleepSince, asleepUnreadLine, minuteOf } from "./fleet-asleep/asleep.ts";
import type { AsleepBox, AsleepRead } from "./fleet-asleep/asleep.ts";
import { readAsleepLive } from "./fleet-asleep/read.ts";
import type { Parked, ParkedBox } from "./fleet-parked.ts";
// A11-205: what the fleet RUNS is `deploy-pins.json`, read by `fleet-pins.ts` alone; this file compares every box with it and holds no version of its own.
import { readExpectedFleet, DRIFT_FIELDS } from "./fleet-pins.ts";
import type { ExpectedFleet, DriftField } from "./fleet-pins.ts";
// #2752: the MAC fallback below reuses fleet-discover.ts's own `normaliseMac` rather than restating it --
// two MAC parsers is how a colon-vs-dash disagreement becomes a resolution that silently never matches.
import { normaliseMac } from "./fleet-discover.ts";
// #3242: where each worker is and whether it is on, from the switch's read-only SNMP. Never throws.
import { readSwitchLive } from "./fleet-switch.ts";
import { main as fleetCli, realDeps as fleetCliDeps } from "./fleet-jobs/cli.ts";
import { exitWhenFlushed } from "./fleet-jobs/exit.ts";
import { readSinceLive, sinceReport, sinceReportLines } from "./fleet-since.ts";
import type { SinceRead } from "./fleet-since.ts";
import { excuseTrials, parseTrials, trialIdleUnreadLine, trialsUnreadLine, readTrialsCommand, trialLines, trialStatuses, withoutTrialDifferences } from "./fleet-trials.ts";
import type { OwnerJob, TrialIdleRead, TrialReading, TrialsRead } from "./fleet-trials.ts";

/**
 * as `doctor`.
 *
 * An unrecognised flag is otherwise IGNORED, so it runs the default and reports success.
 */
refuseUnknownFlags(["--json"], { entry: import.meta.url, command: "npm run fleet:status" });

/** Short: a status table is unreadable if one slow box holds it up. */
const PROBE_TIMEOUT_MS = 5_000;

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

/**
 * The fleet, from the environment if it names one, otherwise from the CONTROL PLANE's own inventory.
 *
 * Both, because the two are used at different moments: `A11Y_WORKERS` is what a run has set, and the
 * control plane's inventory is the durable definition. Falling back rather than requiring the env var
 * means this works in a fresh shell, which is when you most want to ask what the fleet is doing.
 *
 * #1356: NEVER a checkout's own `inventory.yml` — gitignored, and absent on the operator host that
 * actually drives the fleet. A READ-ONLY reporter, so a refusal here is a thrown error naming WHICH of
 * the three causes it was (no source, unparseable, or unreachable), never a silently empty table.
 */
export function fleetToProbe({ readFleet = readControlPlaneFleet }: { readFleet?: () => { workers: FleetWorker[]; refusal: string | null; }; } = {}): FleetWorker[] {
  const named = configuredWorkers();
  if (named.length) return named;
  const fleet = readFleet();
  if (fleet.refusal) {
    throw new Error(`No fleet to report on: A11Y_WORKERS is unset, and ${fleet.refusal}. Set A11Y_WORKERS, `
      + "or fix the control plane's inventory (`npm run fleet:inventory-install`).");
  }
  // The INVENTORY NAME beside the address, because every command that acts on a worker takes the name
  // (`fleet:deploy --limit=a11y-worker-4`, `fleet:sleep`, `lab:job -e worker=`) while this report showed
  // only the address. On 2026-08-24 that cost a wrong action: this table named .224 as the box whose Edge
  // had drifted, and .224 is a11y-worker-FIVE — so `fleet:sleep --limit=a11y-worker-4` put a healthy
  // machine to sleep and left the drifted one serving. A report and a command that cannot be matched up
  // is a report you have to translate, and translation is where the mistake goes.
  return fleet.workers.map(({ name, url, mac, parked }) => {
    const address = url.replace(/^https?:\/\//, "");
    // `controlPlaneFleet` already falls back to the bare address AS the name when the inventory names
    // none -- do not then print it twice.
    const row = { name: name === address ? address : `${name}  ${address}`, url };
    // #2752: carried through so `linkLayerFor` can fall back to a MAC-based re-resolution when this row
    // is unreachable at `url` -- omitted entirely rather than `mac: undefined` when the inventory declares
    // none, matching `controlPlaneFleet`'s own shape and keeping every caller's `deepEqual` honest.
    return { ...row, ...(mac ? { mac } : {}), ...(parked ? { parked } : {}) };
  });
}

/**
 * Runs an attempt, and once more if it throws. The second throw is the one that propagates.
 *
 * One failed request is not evidence the box is off: on 2026-10-11 the first request to each of two boxes
 * that answer `/health` in 11 ms failed `socket hang up`, and the same probe a moment later succeeded (a11ign#4944).
 * Refusing a patch on that one reading stopped a run the fleet could have taken. A box that is really off
 * costs one more timeout, in parallel with the rest.
 */
async function retryOnce<T>(attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch {
    return attempt();
  }
}

/**
 * One worker's state, from both endpoints.
 *
 * Unreachable is a RESULT, not a throw: a fleet report whose job is to say which box is missing must not
 * be taken down by the box that is missing.
 */
export async function probeWorker({ name, url }: { name: string; url: string; }, { request = requestJson }: { request?: typeof requestJson; } = {}): Promise<{
    name: string; url: string; reachable: boolean;
    health?: WorkerHealth; progress?: WorkerProgress; error?: string;
}> {
  const ask = async (path: string) => {
    const response = await request(`${url}${path}`, { timeoutMs: PROBE_TIMEOUT_MS });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json ?? {};
  };
  try {
    // Both at once. Twelve workers probed serially at a 5 s timeout is a minute of staring at nothing.
    const [health, progress] = await retryOnce(() => Promise.all([ask("/health"), ask("/progress")]));
    return { name, url, reachable: true, health, progress };
  } catch (error) {
    return { name, url, reachable: false, error: (error as Error).message ?? String(error) };
  }
}

/** `ready`, `busy`, `warming` or `unreachable` — four states, because collapsing any two loses the point. `withAsleep` makes a fifth out of `unreachable`. */
export function stateOf(probe: WorkerProbe): string {
  if (!probe.reachable) return "unreachable";
  if (probe.health?.busy) return "busy";
  // `ready !== false`, matching workerIsUsable: a worker predating the field reports neither, and
  // calling that "warming" forever would be wrong about a perfectly good older guest.
  if (probe.health?.ready === false) return "warming";
  return "ready";
}

/**
 * What a busy worker is actually doing, in one line.
 *
 * **Gated on `busy`, which this function's own comment always claimed and the code never checked.**
 * `/progress` keeps the last capture's record after it finishes, so an IDLE worker reported the case it
 * had already completed — and `elapsedMs` keeps growing, so it presents as a capture that has been stuck
 * for however long the box has been sitting there. Observed: a `ready` worker showing
 * `36m41s @browserKeptAlive` half an hour after its run ended.
 *
 * That is not cosmetic. A long-running phase is precisely the signature this column exists to surface —
 * "a phase current for four minutes is the one that is stuck" — so a stale record is indistinguishable
 * from the fault it was built to detect, and it gets worse the longer the fleet is healthy. The repo's
 * "404 and 202 are different answers" rule, applied to a status display: *finished* and *still going*
 * must never render the same.
 */
/** What `/health.readiness` says about a worker that is up but cannot capture. */
export type Readiness = {
  reason?: string | null; blockingDialogs?: { title?: string; message?: string; }[];
  foregroundBlockedBy?: string | null; browserConfigError?: string | null;
};

/** A worker's `/health` body, as far as the fleet reads it; every other field rides along unread. */
export type WorkerHealth = {
  code?: string; busy?: boolean; ready?: boolean; environment?: Record<string, unknown>;
  vitals?: { captures?: number; uptimeMinutes?: number; recoveries?: number; [field: string]: unknown };
  readiness?: Readiness | null;
  [field: string]: unknown;
};

/** A worker's `/progress` body: what it is capturing and how long it has been at it. */
export type WorkerProgress = { busy?: boolean; capturing?: string | null; elapsedMs?: number; lastPhase?: string; [field: string]: unknown };

export type WorkerProbe = { name: string, url: string, reachable: boolean, health?: WorkerHealth, progress?: WorkerProgress, error?: string };

export function activityOf(probe: WorkerProbe) {
  const progress = probe.progress;
  // `progress.busy`, not `health.busy`: `capturing` comes from this same payload, and health and progress
  // are two separate requests, so reading the flag from one and the case from the other samples two
  // different instants. Measured on a11y-worker-2: `{busy: false, capturing: ".../table-unassociated-
  // hilltown/bad.html", elapsedMs: 2526239}` -- 42 minutes after that capture finished, and still climbing.
  if (!progress?.busy) return "";
  if (!progress?.capturing) return "";
  const seconds = Math.round((progress.elapsedMs ?? 0) / MS_PER_SECOND);
  const elapsed = seconds >= SECONDS_PER_MINUTE
    ? `${Math.floor(seconds / SECONDS_PER_MINUTE)}m${String(seconds % SECONDS_PER_MINUTE).padStart(2, "0")}s`
    : `${seconds}s`;
  // The phase it is IN is the one after the last completed mark, so the mark's NAME plus its age is what
  // identifies a hang: a phase current for four minutes is the one that is stuck.
  const phase = progress.lastPhase ? ` @${progress.lastPhase}` : "";
  return `${elapsed}${phase}  ${shortUrl(progress.capturing)}`;
}

function shortUrl(url: string) {
  try {
    const { pathname, host } = new URL(url);
    return `${host}${pathname}`;
  } catch {
    return String(url);
  }
}

/** The per-worker rows, as data, so the renderer and `--json` cannot disagree about what was found. */
export function summarise(probes: WorkerProbe[]) {
  return probes.map((probe) => {
    const vitals = probe.health?.vitals ?? null;
    const assessment = assessWorker(vitals);
    return {
      name: probe.name,
      url: probe.url,
      state: stateOf(probe),
      code: probe.health?.code ?? null,
      captures: vitals?.captures ?? null,
      // Machine uptime, so the capture ledger can tell a worker booted since its last poll from one that predates it (#3205).
      uptimeMinutes: vitals?.uptimeMinutes ?? null,
      recoveries: vitals?.recoveries ?? null,
      degraded: assessment.degraded,
      degradedReason: assessment.reason,
      activity: activityOf(probe),
      error: probe.error ?? null,
      // The worker's OWN diagnosis, not re-derived from `ready: false`. `/health.readiness` already names
      // the failed check and, for a dialog, its own text -- see `warmingAdvice`, which turns this into the
      // same fault-plus-fix-command shape `degradedAdvice` gives DEGRADED.
      readiness: probe.health?.readiness ?? null,
      /** When our own power-off switched it off, on an `asleep` row only (A11-1108). */
      asleepSince: undefined as string | undefined,
    };
  });
}

/** DERIVED from `summarise` rather than written out again. The renderer and `--json` must not disagree about what a row is -- which is what the docstring on `summarise` already says the rows exist for -- and a second hand-written description of the same object is how those two come apart. */
export type WorkerRow = ReturnType<typeof summarise>[number];

/**
 * What to DO about a degraded worker, or "" when none is.
 *
 * DEGRADED IS THE FAULT THAT PRODUCES ZERO FAILURES, which makes it the one a reader is least equipped to
 * act on and most likely to skim past. The worker's own retry absorbs every recovery, so captures keep
 * SUCCEEDING and `failures` stays 0 while that box runs at roughly three times a healthy peer's cost --
 * measured 122.9 s against 40.6 s. The eviction rule counts consecutive FAILURES, so it can never fire.
 *
 * Naming the repair beside the state is the whole of this: a reader who has not read the runbook cannot
 * get from "2 recoveries DEGRADED" to "reinstall NVDA on that box", and the row this closes is about
 * exactly that gap.
 *
 * PURE and exported so the advice can be tested without a fleet. It was first written inline in `main`
 * reading a `degradedNames` array built in `renderTable` -- a scope error that would have thrown only
 * when a worker was actually degraded, which is the one moment it must work.
 */
export function degradedAdvice(rows: Array<{ name: string; degraded?: boolean; }> | undefined): string {
  const names = (rows ?? []).filter((r) => r?.degraded).map((r) => String(r.name).split(/\s+/)[0]);
  if (!names.length) return "";
  return `  ${names.length} worker(s) DEGRADED: ${names.join(", ")}.\n`
    + "  Their own retry is absorbing a fault, so captures still SUCCEED and `failures` stays 0 while\n"
    + "  they run at roughly three times a healthy peer's cost. This is the fault that HIDES.\n"
    + "  Repair: `npm run fleet:provision -- --limit=<name>` reinstalls NVDA on that box. Confirm with\n"
    + "  `npm run worker:compare -- <page> <healthy> <degraded>` \u2014 wall time says slower without\n"
    + "  saying where; the phase table says which phase.\n";
}

/**
 * The fix command for one WARMING worker's own diagnosis -- the runbook's "0 phrases,
 * `afterStart.lastSpoken` empty" row (docs/nvda-worker-runbook.md#debugging-error-string--real-cause),
 * matched by the same failed-check names `readiness()` already puts in `reason`, rather than re-derived
 * from `ready: false` alone.
 *
 * Checked in the runbook's own likelihood order: a blocking dialog first (it names itself), then the
 * foreground-lock-timeout fix that clears the commonest cause, then a foreground holder with no dialog
 * sampled yet, then a browser config problem, and only then the generic fallback.
 */
function warmingRemedy(readiness: Readiness, workerName = ""): string {
  const reason = readiness.reason ?? "";
  if (readiness.blockingDialogs?.length) {
    const text = readiness.blockingDialogs.map((d) => d.message || d.title).filter(Boolean).join(" / ");
    // SAME CORRECTION AS THE FOREGROUND BRANCH BELOW, for the same reason: `dismissBlockingDialogs` runs
    // at capture start and a blocked worker is never sent a capture. Try the restart first; it is one
    // command over SSH and it is what actually cleared the three recorded cases.
    return `A modal dialog is blocking input on the guest desktop (${text || "no dialog text captured"}). `
      + "A restart clears it over SSH: `npm run fleet:recover -- --limit=<name>` (~1 min). The "
      + "capture-time dismissal cannot help -- it runs only when a capture starts, and a blocked worker "
      + "is never dispatched one. Only if a restart does not clear it is this a console visit.";
  }
  if (/\bforegroundLockTimeout\b/.test(reason)) {
    return "ForegroundLockTimeout is not 0 in the live session, so Edge cannot take the foreground. Run "
      + "`packages/worker-fleet/src/provisioning/apply-foreground-lock-timeout.ps1` in the interactive "
      + "session and re-capture.";
  }
  if (readiness.foregroundBlockedBy) {
    // `npm run fleet:recover`, NOT A CONSOLE LOGIN, AND THE OLD ADVICE COST REAL DAYS.
    //
    // This branch said "log in at the console and clear it there; it never surfaces over SSH" and that
    // was true when written. #1733 then made `prepareDesktop` CLEAR a foreground holder instead of only
    // recording it -- but that self-heal runs AT THE START OF A CAPTURE, and a held worker reports
    // `not ready`, so no capture is ever dispatched to it. THE FIX IS GATED BEHIND THE FAULT IT FIXES.
    // What does clear it is a restart, which `recover.yml` does over SSH and which is EXEMPT from the
    // busy-worker refusal precisely because it exists for a box that is busy AND wedged.
    //
    // MEASURED THREE TIMES, same `ShellExperienceHost` / "New notification" toast: `a11y-worker-4` held
    // 4.9 days, `a11y-worker-10` 4.6 days (withdrawn from the fleet on a note that said it answered
    // neither /health nor SSH nor ICMP -- two of those three were false), and `a11y-worker-3` on
    // 2026-09-20, cleared in 53 seconds by `fleet:recover --limit=a11y-worker-3`.
    //
    // THE ADVICE IS WHAT COST THE THIRD ONE. `orchestrator` diagnosed it correctly, read this sentence
    // out of `fleet:status`, and reported to the chairman that the box "needs a console login" -- so
    // nine healthy workers idled behind a remedy it already had permission to run.
    // `-- --limit=`, WITH THE npm SEPARATOR. Without it npm eats the flag and the script runs
    // against the WHOLE fleet -- a printed command that does not do what it says is worse than
    // none, and this one would have rebooted ten boxes instead of the one named above it.
    const limit = workerName ? ` -- --limit=${workerName}` : " -- --limit=<name>";
    return `${readiness.foregroundBlockedBy} holds the foreground, so Edge cannot take it. A restart `
      + `clears it OVER SSH: \`npm run fleet:recover${limit}\` (~1 min). Do NOT wait for the capture-time `
      + "self-heal -- `prepareDesktop` clears a holder only when a capture STARTS, and a held worker is "
      + "never dispatched one. Only if a restart does not clear it is this a console visit.";
  }
  if (/\bbrowserConfigured\b/.test(reason)) {
    return `A11Y_BROWSER is misconfigured on this guest (${readiness.browserConfigError ?? "no detail reported"}) `
      + "-- fix the worker's environment and redeploy.";
  }
  if (/\bbrowser\b/.test(reason)) {
    return "The browser check itself failed -- reinstall/reprovision this guest: "
      + "`npm run fleet:provision -- --limit=<name>`.";
  }
  return `See docs/nvda-worker-runbook.md#debugging-error-string--real-cause for "${reason}".`;
}

/**
 * What to DO about a worker stuck WARMING, or "" when none is. `stateOf` has said WARMING since this file
 * existed, and until now that is all a reader ever saw -- exactly the "state a reader must interpret" gap
 * DEGRADED already got a remedy for. `readiness.reason` is read here, never re-derived, so this cannot
 * disagree with what `/health` itself diagnosed.
 */
export function warmingAdvice(rows: Array<{
        name: string; state?: string;
        readiness?: {
            reason?: string | null; blockingDialogs?: { title?: string; message?: string; }[];
            foregroundBlockedBy?: string | null; browserConfigError?: string | null;
        } | null;
    }> | undefined): string {
  const stuck = (rows ?? []).filter((r) => r?.state === "warming" && r.readiness?.reason);
  if (!stuck.length) return "";
  return stuck.map((row) => {
    const name = String(row.name).split(/\s+/)[0];
    return `  ${name} WARMING: ${row.readiness?.reason}\n  ${warmingRemedy(row.readiness as Readiness, name)}\n`;
  }).join("");
}

function renderTable(rows: WorkerRow[]) {
  const width = (pick: (row: WorkerRow) => unknown) =>
    Math.max(...rows.map((r) => String(pick(r) ?? "").length), 0);
  const nameWidth = Math.max(width((r) => r.name), "worker".length);
  const stateWidth = Math.max(width((r) => r.state), "state".length);

  const lines = [
    `  ${"worker".padEnd(nameWidth)}  ${"state".padEnd(stateWidth)}  ${"code".padEnd(16)}  vitals / doing`,
    `  ${"-".repeat(nameWidth)}  ${"-".repeat(stateWidth)}  ${"-".repeat(16)}  ${"-".repeat(30)}`,
  ];
  for (const row of rows) {
    const silentWords = row.asleepSince ? `switched off by us at ${minuteOf(row.asleepSince)}` : (row.error ?? "");
    const vitals = row.captures === null
      ? silentWords
      : `${row.captures} captures, ${row.recoveries} recoveries${row.degraded ? "  DEGRADED" : ""}`;
    // DEGRADED IS THE FAULT THAT PRODUCES ZERO FAILURES, so a reader is least likely to know what to do
    // about it and most likely to read it as noise. The worker's own retry absorbs every recovery, so
    // `failures` stays 0 while that box runs at ~3x its neighbours' cost -- measured 122.9 s against a
    // healthy peer's 40.6 s. Naming the repair beside it is the difference between a number a reader must
    // interpret and an instruction they can follow.

    lines.push(`  ${row.name.padEnd(nameWidth)}  ${row.state.padEnd(stateWidth)}  `
      + `${String(row.code ?? "-").padEnd(16)}  ${row.activity || vitals}`);
    // A degraded worker still SERVES, so it is a line under the row rather than a state: pulling it
    // from a small pool costs more throughput than it saves, and the run retires it on its own terms.
    if (row.degraded) lines.push(`  ${" ".repeat(nameWidth)}  -> ${row.degradedReason}`);
    // Same shape for WARMING: the reason is right under the row it explains, and the fix command follows
    // in `warmingAdvice`'s block -- a reader should never have to scroll to connect a state to its cause.
    if (row.state === "warming" && row.readiness?.reason) {
      lines.push(`  ${" ".repeat(nameWidth)}  -> ${row.readiness.reason}`);
    }
  }
  return lines;
}

/** Shared by both gap clauses: the reason a coverage hole is invisible in the comparison itself. */
const READS_AS_AGREEMENT = "A field no guest reports draws no values to disagree about, so it reads "
  + "exactly like a field every guest agrees on";

/**
 * THE FIELD AXIS OF THE SAME QUESTION — #1997. `null` when field coverage is no objection.
 *
 * Two cannot-asks, one shape. `undefined` coverage is a caller that never asked which fields were
 * compared; a non-empty `unchecked` is a field the guests were asked about and NONE of them answered.
 * Both are reported as UNKNOWN and both name what to do about it, because "fix the fleet" and "pass the
 * coverage" are different instructions and a reader cannot guess which one they are looking at.
 *
 * A field reported by ONE guest of ten IS a gap too — #2019, and this comment used to say the opposite.
 * The two are different gaps and they get their own sentences, because the remedy differs: `0 of N` is
 * nobody could be asked and sends a reader to the FIELD; `k of N` is some boxes did not report it and
 * sends them to the BOXES. They are reported together when both hold, in one UNKNOWN.
 *
 * NO COUNTS SUPPLIED IS THE SAME CANNOT-ASK AS NO COVERAGE AT ALL. A `fields` without `coverage` is a
 * caller carrying a pre-#2019 shape: it has answered "did anybody report each field" and not "how many",
 * so it cannot rule out the 1-of-10 case, and it takes the same line rather than a permissive pass.
 *
 * BOTH CLAUSES READ `coverage` AND NEITHER READS `compared`/`unchecked`. The two lists are the same
 * measurement thresholded, and reading the zero case off one while reading the partial case off the other
 * gives one fact two sources that can disagree -- a fixture with `unchecked: []` and a `reported: 0` count
 * read CONSISTENT while this function was written that way, which is the defect of this whole family in
 * miniature. The lists stay in the RETURN VALUE, where they are what a caller greps for the remedy.
 *
 *
 * @param {string} across the `across N of M` clause, so both lines still report what WAS measured
 */
function fieldCoverageGap(fields: {
        compared: string[]; unchecked: string[];
        coverage?: { field: string; reported: number; asked: number; }[];
    } | undefined, across: string): { state: "UNKNOWN"; line: string; } | null {
  const coverage = fields?.coverage;
  if (coverage === undefined) {
    return { state: "UNKNOWN",
      line: `fleet UNKNOWN — the environments agree ${across}, and no field coverage was supplied, so `
        + `WHICH fields were compared, and by HOW MANY guests, was never asked. ${READS_AS_AGREEMENT} — `
        + "pass `fleetConsistency`'s `fields`" };
  }
  const gaps = [uncheckedClause(coverage), partialClause(coverage)].filter((clause) => clause !== null);
  if (gaps.length === 0) return null;
  const whole = coverage.filter(({ reported, asked }) => reported === asked).length;
  return { state: "UNKNOWN",
    line: `fleet UNKNOWN — the environments agree ${across} on ${whole} of ${coverage.length} `
      + `fields. ${gaps.join(" ")}` };
}

/** #1997's clause: the fields asked of everybody and answered by nobody. `null` when there are none. */
function uncheckedClause(coverage: { field: string; reported: number; asked: number; }[]): string | null {
  const unchecked = coverage.filter(({ reported }) => reported === 0).map(({ field }) => field);
  if (unchecked.length === 0) return null;
  return `${unchecked.length} ${unchecked.length === 1 ? "was" : "were"} compared on NO guest: `
    + `${unchecked.join(", ")}. ${READS_AS_AGREEMENT}, so this is not a consistent fleet until the guests `
    + "report it. Deploy them (`npm run fleet:deploy`), or take the field out of `MUST_MATCH`";
}

/**
 * #2019's clause: the fields SOME compared guests reported and others did not, each with `k of N`.
 *
 * NAMED WITH ITS COUNT, never counted. "1 field was partly reported" sends a reader back to this command;
 * "displayMode: 1 of 10 reported it" tells them nine boxes owe an answer, which is the finding.
 */
function partialClause(coverage: { field: string; reported: number; asked: number; }[]): string | null {
  const partial = coverage.filter(({ reported, asked }) => reported > 0 && reported < asked);
  if (partial.length === 0) return null;
  const named = partial.map(({ field, reported, asked }) => `${field} (${reported} of ${asked} reported it)`);
  return `${partial.length} ${partial.length === 1 ? "was" : "were"} reported by only SOME of the compared `
    + `guests: ${named.join(", ")}. A guest that did not report the field and has drifted reads exactly `
    + "like one that agrees, which is the guest axis' own rule (#920) one axis over, so this is not a "
    + "consistent fleet until every compared guest reports it. Finish the converge "
    + "(`npm run fleet:deploy`), or take the field out of `MUST_MATCH`";
}

/**
 * THE CONSISTENCY VERDICT, WITH ITS DENOMINATOR — #920.
 *
 * NAMED `consistencyVerdict`, NOT `fleetVerdict`, and the first version was the second. `fleetVerdict`
 * is the shared gate helper in `packages/lab/src/gates/fleet.mjs`, and `exit-code-contract.test.ts`
 * detects adoption of the exit-code contract by that name — so a same-named function here made this
 * file read as adopting a contract it does not use, while also being listed as DOCUMENTED. CI caught
 * it as "a script cannot adopt the contract AND carry its own". A name that is already somebody
 * else's identifier is a claim about what the code does, in exactly the way a comment is.
 *
 * `fleetStatus` compared only the boxes that answered and printed `fleet CONSISTENT` over them, while the
 * reachability count sat on a separate line. **An unreachable box that has drifted reads as agreement.**
 * Measured: the status read CONSISTENT over nine boxes, and the tenth — excluded for not answering — was
 * `a11y-worker-4`, on Windows `10.0.26200` where the other nine are on `10.0.22631`. The OS is a
 * capture-cache key, so the fleet was inconsistent, the command said otherwise for a day, and five
 * captures (#29) were taken on the divergent box in that time.
 *
 * `ceo`'s ruling: **never CONSISTENT over a subset.** Three states, and two of them must not collapse:
 *
 *   `CONSISTENT`    every box in the inventory was compared, and they agree
 *   `INCONSISTENT`  the boxes that WERE compared disagree — a real finding whatever the rest would say
 *   `UNKNOWN`       the compared ones agree, but not all of them could be compared
 *
 * "Nine agree and one did not answer" is not "ten disagree", and a reader acts differently on each: the
 * first is a box to reach, the second is a fleet to re-provision.
 *
 * **The denominator is `compared`, not `reachable`**, and the difference is the same defect one level
 * down. `fleetConsistency` drops a guest that reports no `environment` before comparing, so a box can
 * answer `/health` and still not be in the set the verdict is about. Using the reachable count here would
 * have fixed the instance and left the class.
 *
 * `doctor`'s `checkFleetConsistency` already says "N of M guests agree … the rest could not be asked". It
 * learned this first; this command, whose whole job is to describe the fleet, never did.
 *
 * **AND A CLEAN ENVIRONMENT COMPARISON IS NOT A USABLE FLEET — #1029.** This function used to take no
 * readiness input at all, so its verdict was byte-identical whether or not a box could capture. Measured:
 * `a11y-worker-4` sat `warming` behind a `PhoneExperienceHost` dialog for ~19.7 hours while this line read
 * `fleet CONSISTENT across 10 of 10 — these workers are interchangeable for capture`. They were not
 * interchangeable; one of them could not capture at all.
 *
 * That is THE SAME CLASS as the denominator lesson above, one field over: it was applied to which boxes
 * were COMPARED and never to whether a compared box can WORK. A guest that answers `/health`, reports a
 * matching environment and cannot start NVDA was counted as agreeing, and the headline called the set
 * interchangeable. `ready` is the field this repo already ruled you dispatch on; the headline verdict was
 * the one place that did not.
 *
 * **Two facts, one verdict, and the verdict is the pessimistic one.** The consistency answer is not
 * deleted — it is real, separate, and still printed in the BLOCKED line — it simply may no longer stand
 * in for usability.
 *
 * **AND NO READINESS SUPPLIED IS `UNKNOWN`, NOT `CONSISTENT`.** `rows` has no default: a caller that omits
 * it has not asked whether the fleet can capture, and answering the permissive way is the same defect this
 * function was fixed for, one door over. worker-judge's tiebreak, reviewing #1048: when the safe direction
 * and the permissive direction are one line apart, take the safe one.
 *
 * `busy` IS NOT A FAULT. A worker mid-capture is the system working, and refusing a healthy fleet under
 * load is the easy wrong fix; only `warming` and `unreachable` may hold the headline down.
 *
 * **AND THE SAME CLASS A FOURTH TIME, ONE FIELD OVER -- #1997.** Every ruling above is about which BOXES
 * were compared, or whether a compared box can WORK. None of them asked which FIELDS were compared. A
 * `MUST_MATCH` entry that no guest reports draws no values, so `fleetConsistency` finds nothing to
 * disagree about and this function called the fleet interchangeable: measured 2026-09-22T20:09Z, at the
 * merge of #1953 that added the field, `displayMode` was compared on 0 of 10 guests while this line read
 * `fleet CONSISTENT across 10 of 10`. The sentence #1953 was filed about printed again at #1953's own
 * code, because the instance was fixed and the class was not.
 *
 * **Ruling: a field compared on nobody is `UNKNOWN`, not `CONSISTENT` with a footnote.** The third
 * precedent above is this row's argument verbatim -- "NO READINESS SUPPLIED IS CANNOT ASK, NOT 'ALL
 * READY'" -- and nothing here gates on the state (the exit code is `reachable === 0`, and
 * `linkGateFor` reads only `linkLayer`), so the cost of the pessimistic answer is an honest headline
 * rather than a blocked capture. The deploy that closes the gap is the remedy, and the line names it.
 * A caveat line under a CONSISTENT headline was the alternative, and it loses on the one thing that
 * matters here: the word is what a reader takes away, which is why #920 refused it as a substring.
 *
 * **AND THE SAME CLASS A FIFTH TIME, AT A THRESHOLD RATHER THAN A ZERO -- #2019.** #1997 above ruled
 * 0-of-10 and deliberately stopped there, so a field ONE guest of ten reported was still `compared` and
 * the headline still read `these workers are interchangeable for capture` on the strength of that one
 * reading. Nine guests' value was unknown; the tenth agreed with itself.
 *
 * **Ruling (`product-manager`, 2026-09-22): a `MUST_MATCH` field that any COMPARED guest does not report
 * is `UNKNOWN`, with the field named and its reporter count.** The guest axis is already ruled -- #920's
 * `UNKNOWN` is *"the compared agree, and some could not be compared"* -- and a field reported by 1 of 10
 * guests is that sentence verbatim, one axis over. Two axes of one sentence must not get opposite
 * verdicts.
 *
 * **The measured reason, because the next reader will meet the same "but rolling deploys" objection.**
 * The objection prices this as every rolling deploy reading UNKNOWN for its whole duration, held for days
 * behind a priced field decision (#1926). **This fleet does not roll.** `--serial=0`, all boxes at once,
 * is the documented normal converge, and the reason is this same consistency check: `provisionRevision`
 * is both a cache key and a `MUST_MATCH` field, so one box ahead of its peers already reads INCONSISTENT
 * today -- *"a canary box is not a safety measure, it IS the failure mode"*. Measured 10 m 07 s across
 * five boxes against 26 minutes serial (`docs/operational-lessons.md#fleetprovision---serial0-and-the-sre-workbook`),
 * and `fleet:deploy` is likewise one play across the inventory. So the partial window is ONE CONVERGE
 * RUN, not days, and the days-long case -- 0 of 10 -- is #1997's, already UNKNOWN. This adds minutes at
 * the tail of a converge, not a new long-lived UNKNOWN. A partial coverage that OUTLIVES a converge is
 * the finding, not the noise: either the run did not reach those boxes, or their probe for the field
 * failed, which is #1953's own point that a stamp cannot fail closed on a thing it does not read.
 *
 * Answer 2 (a coverage line under a CONSISTENT word) was refused for the reason #920 already gave on the
 * sibling axis, and answer 3 (report coverage only when a deploy does not explain it) for coupling this
 * verdict to deploy state to buy nothing once the window is a single run -- the `fleet BUILD SPLIT — Worker code`
 * line (A11-204; the `fleet SPLIT` line over `status.codes` before it) prints that explanation as its own adjacent line, which is where it belongs.
 *
 * @param {{ consistent: boolean, compared: number, total: number, mismatches?: unknown[],
 *           rows?: { name?: string, state?: string }[],
 *           fields?: { compared: string[], unchecked: string[],
 *                      coverage?: { field: string, reported: number, asked: number }[] },
 *           reportedOnly?: { field: string, why: string, values: Record<string, unknown>,
 *                            reported: number, asked: number,
 *                            state: "drifted" | "unreported" }[] }} input `rows`
 *   carries each box's `stateOf`, `fields` `fleetConsistency`'s field coverage. Neither has a default,
 *   for the same reason, and nor does `fields.coverage` (#2019). `reportedOnly` is the one input here
 *   that DOES default, and `withReportedDrift` below states why: it is the channel that gates nothing.
 */
export function consistencyVerdict(input: {
        consistent: boolean; compared: number; total: number; mismatches?: unknown[];
        rows?: { name?: string; state?: string; }[];
        fields?: {
            compared: string[]; unchecked: string[];
            coverage?: { field: string; reported: number; asked: number; }[];
        };
        reportedOnly?: {
            field: string; why: string; values: Record<string, unknown>;
            reported: number; asked: number;
            state: "drifted" | "unreported";
        }[];
    }): { state: "CONSISTENT" | "INCONSISTENT" | "UNKNOWN" | "BLOCKED"; line: string; } {
  return withReportedDrift(gatedVerdict(input), input.reportedOnly ?? [],
    `across ${input.compared} of ${input.total}`);
}

/**
 * THE REPORTED-ONLY CHANNEL, ON THE LINE A READER SEES — #2063.
 *
 * `fleetConsistency`'s third channel is compared and named and gates nothing, and this is where the
 * "named" half is paid. `fleet:status` printed `fleet CONSISTENT across 10 of 10 — these workers are
 * interchangeable for capture` over a fleet running v24.19.0 on workers 2-6 and v24.20.0 on 7-11
 * (measured 2026-09-23T06:55Z, every other reported field identical), because the field it differed on
 * was not one the check had. The headline was not wrong about what it compared; it claimed more than it
 * compared, which is this file's own recurring defect with the axis changed again.
 *
 * SO THE INTERCHANGEABILITY SENTENCE IS REPLACED RATHER THAN APPENDED TO. A drift clause bolted onto
 * `these workers are interchangeable for capture` leaves that claim in the reader's takeaway, which is
 * exactly what #920 refused when it declined to fix a CONSISTENT headline with a footnote. On every other
 * verdict the clause is appended, because none of those lines claims interchangeability in the first
 * place — INCONSISTENT, UNKNOWN and BLOCKED are already saying the fleet is not usable as-is.
 *
 * AND THE STATE IS NEVER TOUCHED, which is the ruling. `capture-fleet-guard` reads `mismatches` and
 * `fields.coverage` and this channel is in neither, so a drift here cannot refuse a run — and it must not
 * acquire that power through the headline either, since `fieldCoverageGap` turning the headline UNKNOWN
 * is the same sentence an operator reads as "do not start a run".
 *
 * NO DEFAULT REFUSAL, DELIBERATELY, AND IT IS NOT THE DEFAULT THIS FILE KEEPS REFUSING. `rows` and
 * `fields` have no default because their absence is a GATING question left unasked, and answering it
 * permissively is how #1029 and #1997 happened. This channel is defined as never gating, so answering its
 * absence pessimistically would hand a reported-only field the power over the verdict that the ruling
 * exists to withhold. What a caller must not lose is the field a NOBODY reports — and that is carried
 * inside the channel, as `unreported`, rather than by an absent argument.
 *
 *
 *
 * @param {string} across the `across N of M` clause, so the rewritten line keeps its denominator
 */
function withReportedDrift(verdict: { state: "CONSISTENT" | "INCONSISTENT" | "UNKNOWN" | "BLOCKED"; line: string; }, reportedOnly: {
        field: string; why: string; values: Record<string, unknown>; reported: number;
        asked: number; state: "drifted" | "unreported";
    }[], across: string): { state: "CONSISTENT" | "INCONSISTENT" | "UNKNOWN" | "BLOCKED"; line: string; } {
  if (reportedOnly.length === 0) return verdict;
  const named = describeReportedOnly(reportedOnly).join("; ");
  const noted = `Reported, never gated (#2063): ${named}. A run is not refused for this`;
  if (verdict.state !== "CONSISTENT") return { ...verdict, line: `${verdict.line}. ${noted}` };
  return { state: "CONSISTENT",
    line: `fleet CONSISTENT ${across} on every field that gates a capture — and these workers are NOT `
      + `identical: ${noted}` };
}

/** The verdict the gating channels produce, before the reported-only one qualifies it. */
function gatedVerdict({ consistent, compared, total, mismatches = [], rows, fields }: {
        consistent: boolean; compared: number; total: number; mismatches?: unknown[];
        rows?: { name?: string; state?: string; }[];
        fields?: {
            compared: string[]; unchecked: string[];
            coverage?: { field: string; reported: number; asked: number; }[];
        };
    }): { state: "CONSISTENT" | "INCONSISTENT" | "UNKNOWN" | "BLOCKED"; line: string; } {
  const across = `across ${compared} of ${total}`;
  if (compared === 0) {
    return { state: "UNKNOWN",
      line: `fleet UNKNOWN — 0 of ${total} boxes reported an environment to compare` };
  }
  if (!consistent) {
    return { state: "INCONSISTENT",
      line: `fleet INCONSISTENT ${across} — ${describeMismatches(mismatches as Parameters<typeof describeMismatches>[0]).join("; ")}` };
  }
  if (compared < total) {
    return { state: "UNKNOWN",
      line: `fleet UNKNOWN — the ${compared} compared agree, and ${total - compared} of ${total} could not be `
        + "compared. A box that did not answer and has drifted reads exactly like one that agrees, so this "
        + "is not a consistent fleet until it answers" };
  }
  // NO READINESS SUPPLIED IS CANNOT ASK, NOT "ALL READY". A default that silently answers the permissive
  // way is the 19.7 hours in miniature: this function's whole defect was answering a question it had not
  // been given the inputs for. There is exactly one production caller and it passes `rows`, so this
  // changes no real verdict -- it closes the door through which the same bug walks back in.
  if (rows === undefined) {
    return { state: "UNKNOWN",
      line: `fleet UNKNOWN — the environments agree ${across}, and no readiness was supplied, so whether `
        + "these boxes can capture was never asked. A consistent environment is not a usable fleet" };
  }
  // WHICH FIELDS AGREED IS A SECOND CANNOT-ASK, and it gets the same treatment as the readiness one
  // above: no default, because a caller that did not pass `fleetConsistency`'s coverage has not asked
  // which fields the comparison was about, and answering the permissive way is how #1997 happened.
  const coverage = fieldCoverageGap(fields, across);
  if (coverage) return coverage;
  // NAMED, NEVER COUNTED. "blocked" and "blocked on a11y-worker-4, warming" are different instructions:
  // one sends a reader to `fleet:status` again, the other sends them to a box.
  const blocked = rows.filter((row) => row.state === "warming" || row.state === "unreachable");
  if (blocked.length > 0) {
    const named = blocked.map((row) => `${row.name ?? "an unnamed box"}, ${row.state}`).join("; ");
    return { state: "BLOCKED",
      line: `fleet BLOCKED — the environments agree ${across}, and ${blocked.length} of ${total} cannot `
        + `capture: ${named}. A consistent environment is not a usable fleet, and this line used to read `
        + "CONSISTENT for 19.7 hours while a box was held behind a dialog" };
  }
  return { state: "CONSISTENT",
    line: `fleet CONSISTENT ${across} — these workers are interchangeable for capture` };
}

// --- #1298: IS A BOX THAT DOES NOT ANSWER ON THE NETWORK AT ALL? ---

/**
 * THE LINK-LAYER READ'S WINDOW. On a send, Linux moves a STALE neighbour entry to DELAY, waits
 * `delay_first_probe_time` (5 s by default) for a confirmation, then sends `ucast_solicit` (3) probes a
 * second apart before FAILED -- roughly nine seconds from the ping to an answer. Twelve polls a second
 * apart cover that, and the read is paid only when a box did not answer `/health`.
 */
const NEIGHBOUR_POLLS = 12;
const NEIGHBOUR_READ_TIMEOUT_MS = 45_000;
/** ssh's own exit status for a connection it could not make, as distinct from the remote command's. */
const SSH_OWN_FAILURE = 255;
/** The injection guard for `neighbourScript`, not tidiness: that string is parsed by a remote shell. */
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * THE FOUR LAYER-2 ANSWERS for a box that did not answer `/health` -- #1298, amended by `ceo` 2026-09-13.
 *
 * The chairman's direction: "We need to be able to easily determine when a machine is offline." During
 * #918's rollout a worker with a loose Ethernet cable read `EHOSTDOWN` on the capture port and UNREACHABLE
 * to the provisioning play -- the signature of a powered-off box, a wedged NIC, a wrong address and a
 * firewall alike -- and nothing said "this box is not on the network at all" before a key install was
 * attempted on it.
 *
 * FOUR, NOT THREE. `on` and `off` are the two answers the link layer gives. `unasked` is the control plane
 * not being there to ask. `noVerdict` is asking and getting a cached entry that never settled: measured
 * 2026-09-13 by `fleet-link-view.yml`, 8 of 10 HEALTHY boxes still read STALE after a probe, so folding it
 * into either answer would send somebody on the wrong errand.
 */
export const LINK = Object.freeze({ ON: "on", OFF: "off", NO_VERDICT: "noVerdict", UNASKED: "unasked" });

export type LinkAnswer = { verdict: string, detail: string };
export type LinkAnswers = Map<string, LinkAnswer>;

/**
 * One box's answer from its neighbour-table lines over the polling window, oldest first.
 *
 * ONLY `REACHABLE` AND `FAILED` ARE ANSWERS -- the rule `fleet-link-view.yml` measured its way to -- and the
 * LAST one seen is reported, because the question is whether the box is on the wire now. An address that
 * never appeared at all was never resolved from the control plane, so it is not on that segment: that is
 * no verdict, never OFF. Not seen is not absent.
 *
 * @param {string[]} lines `ip neigh show <address>` per poll, "" where the table had no entry
 */
export function linkVerdictOf(lines: string[]): LinkAnswer {
  const states = lines.map((line) => line.trim().split(/\s+/).pop() ?? "").filter(Boolean);
  const answer = states.filter((state) => state === "REACHABLE" || state === "FAILED").pop();
  if (answer === "REACHABLE") return { verdict: LINK.ON, detail: answer };
  if (answer === "FAILED") return { verdict: LINK.OFF, detail: answer };
  if (!states.length) {
    return { verdict: LINK.NO_VERDICT,
      detail: "never in the control plane's neighbour table, so not on its segment" };
  }
  return { verdict: LINK.NO_VERDICT,
    detail: `last read ${states[states.length - 1]}, a cached entry that never settled` };
}

/**
 * The command the control plane runs: one ping per address so the kernel re-resolves it, then each
 * address's neighbour entry once a second. Every address has matched `IPV4` before it is interpolated.
 */
export function neighbourScript(addresses: string[]): string {
  const refused = addresses.filter((address) => !IPV4.test(address));
  if (refused.length) {
    throw new Error(`neighbourScript: not IPv4 addresses, refusing to send them to a shell: ${refused.join(", ")}`);
  }
  const list = addresses.join(" ");
  return `for a in ${list}; do ping -c 1 -W 1 "$a" >/dev/null 2>&1 & done; i=0; `
    + `while [ "$i" -lt ${NEIGHBOUR_POLLS} ]; do for a in ${list}; do `
    + `printf '%s|%s\\n' "$a" "$(ip neigh show "$a")"; done; `
    + "sleep 1; i=$((i+1)); done; wait";
}

/** `address|neighbour line`, one per poll, into each address's lines in order. */
export function parseNeighbourPolls(stdout: string): Map<string, string[]> {
  const polls: Map<string, string[]> = new Map();
  for (const line of stdout.split("\n")) {
    const bar = line.indexOf("|");
    if (bar < 0) continue;
    const address = line.slice(0, bar);
    polls.set(address, [...(polls.get(address) ?? []), line.slice(bar + 1)]);
  }
  return polls;
}

function addressOf(url: string) {
  try {
    return new URL(url).hostname;
  } catch (error) {
    return `${url} (${(error as Error).message})`;
  }
}

function controlPlaneFromEnvironment(): { host: string; key: string; } {
  return { host: requireControlPlaneHost(), key: requireControlPlaneKey() };
}

/**
 * WHICH FAILURE decides the words -- worker-capture's should-fix on #1311.
 *
 * Only ssh's own 255, or ssh never starting, means the control plane was NOT ASKED. Any other non-zero
 * status means it answered and the script failed there, and a timeout or a kill cannot say which -- so
 * those are no verdict, never "control plane unreachable", which would send somebody to check a network
 * path that worked. The gate holds on every one of them alike; only the errand differs.
 *
 * `error` alone does not mean ssh never started -- output past `maxBuffer` (`ENOBUFS`) and a few other
 * failures arrive as a real `error` on a child that DID run. Only a spawn that never ran has `pid` 0
 * (the shape #1301 settled on for the identical mistake in `describeSpawnFailure`), so "ssh could not be
 * started" is `error && !pid`, never `error` alone -- otherwise every one of those reads as `UNASKED`
 * and renders `unknown (control plane unreachable)` for boxes ssh never failed to ask about.
 *
 * @param {{ error?: NodeJS.ErrnoException, status: number | null, pid?: number }} result what `spawnSync` returned
 * @returns {LinkAnswer | null} null when the read succeeded
 */
export function failedRead({ error, status, pid }: { error?: NodeJS.ErrnoException; status: number | null; pid?: number; }): LinkAnswer | null {
  if (error?.code === "ETIMEDOUT") {
    return { verdict: LINK.NO_VERDICT, detail: `the read did not finish within ${NEIGHBOUR_READ_TIMEOUT_MS / MS_PER_SECOND} s, `
      + "so whether the control plane answered is not known" };
  }
  if (error && !pid) return { verdict: LINK.UNASKED, detail: `ssh could not be started (${error.message})` };
  if (error) {
    return { verdict: LINK.NO_VERDICT, detail: `ssh started (pid ${pid}) but the read failed locally `
      + `(${error.code ?? error.message}), so whether the control plane answered is not known` };
  }
  if (status === SSH_OWN_FAILURE) return { verdict: LINK.UNASKED, detail: "ssh exit 255, ssh's own connection failure" };
  if (status === null) {
    return { verdict: LINK.NO_VERDICT, detail: "ssh was killed before the read finished, so whether the control plane answered is not known" };
  }
  if (status !== 0) {
    return { verdict: LINK.NO_VERDICT, detail: `the control plane answered, but the read failed there (remote exit ${status})` };
  }
  return null;
}

/** One ssh to the control plane for every address, or the answer every box gets when the read failed. */
function askControlPlane(addresses: string[], { run, controlPlane }: { run: typeof spawnSync; controlPlane: () => { host: string; key: string; }; }): { failed: LinkAnswer | null; polls: Map<string, string[]>; } {
  let target: { host: string; key: string; };
  try {
    target = controlPlane();
  } catch (error) {
    const why = String((error as Error).message ?? error).split(" -- ")[0];
    return { failed: { verdict: LINK.UNASKED, detail: `this shell was never told where it is (${why})` }, polls: new Map() };
  }
  const result = run("ssh", ["-i", target.key, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no",
    "-o", "ConnectTimeout=10", `root@${target.host}`, neighbourScript(addresses)],
  { encoding: "utf8", timeout: NEIGHBOUR_READ_TIMEOUT_MS });
  const failed = failedRead(result);
  return { failed, polls: failed ? new Map() : parseNeighbourPolls(String(result.stdout ?? "")) };
}

function answerFor(polls: Map<string, string[]>, address: string): LinkAnswer {
  const lines = polls.get(address);
  return lines ? linkVerdictOf(lines)
    : { verdict: LINK.NO_VERDICT, detail: "the read returned nothing for this address" };
}

/**
 * Asks the control plane's neighbour table about the boxes that did not answer `/health`.
 *
 * FROM THE CONTROL PLANE, because it sits on the workers' segment and this shell may not: the operator Mac
 * could not resolve most of the fleet at layer 2. The ssh call is built from `control-plane-host.ts` the
 * way `lab-pipeline.ts` builds its own, since `fleet-playbook.ts`'s helper is private to that file.
 *
 * NEVER THROWS, for the reason `probeWorker` does not: a report on which box is missing must not be taken
 * down by the question it asks about that box.
 *
 *
 *
 * @returns {LinkAnswers} keyed by row name
 */
export function readLinkLayer(rows: { name: string; url: string; }[], { run = spawnSync, controlPlane = controlPlaneFromEnvironment }: { run?: typeof spawnSync; controlPlane?: () => { host: string; key: string; }; } = {}): LinkAnswers {
  const answers: LinkAnswers = new Map();
  const askable: { name: string; address: string; }[] = [];
  for (const { name, url } of rows) {
    const address = addressOf(url);
    if (IPV4.test(address)) askable.push({ name, address });
    else answers.set(name, { verdict: LINK.NO_VERDICT, detail: `named by hostname (${address}), which no neighbour table lists` });
  }
  if (!askable.length) return answers;
  const { failed, polls } = askControlPlane(askable.map(({ address }) => address), { run, controlPlane });
  for (const { name, address } of askable) answers.set(name, failed ?? answerFor(polls, address));
  return answers;
}

/** @param {string} name a row name, `<inventory name>  <address>` when the inventory supplied it */
export function inventoryName(name: string) {
  return String(name).split(/\s+/)[0];
}

/** The words, one line per box. The four never share a line: they are four different errands. */
export function linkLine(name: string, { verdict, detail }: LinkAnswer): string {
  if (verdict === LINK.OFF) return `OFF THE NETWORK (no layer-2 answer from ${name}: check cable and power)`;
  if (verdict === LINK.ON) {
    return `ON THE NETWORK, worker not answering (${name} answers at layer 2: the machine is on the wire, `
      + "the worker on it is not serving)";
  }
  if (verdict === LINK.UNASKED) return `unknown (control plane unreachable) for ${name}: ${detail}`;
  return `unknown (no layer-2 verdict for ${name}: ${detail})`;
}

/** What a person can do about OFF, and what layer 2 cannot tell them -- #1298's "the message says so". */
const OFF_ADVICE = [
  "  Layer 2 cannot tell a powered-off box, an OS that is not up, and a running machine whose link is down",
  "  (#918: a loose cable, uptime 1303 min throughout). Try `npm run fleet:wake -- <name>` once; if it stays",
  "  OFF it is a walk to the machine, which only the chairman can make. DELIVER IT: label the row `needs:chairman` and",
  "  @-mention `@DanBeckDev` in the brief naming the box by inventory name (nothing reads a sentence, and the label is read);",
  "  do that before anything else is tried on it.",
];

// --- #2752: a box unreachable at its PINNED address may only have drifted under DHCP -----------------

/** How many addresses a ping sweep covers -- matches `fleet-discover.ts`'s own `scan()`, a whole /24. */
const LAST_HOST_IN_SUBNET = 254;
/** One second per ping, in parallel across the subnet -- `ip neigh show` runs only after every ping returns. */
const MAC_RESOLVE_PING_TIMEOUT_S = 1;
/** Generous: 254 pings run in parallel, not serially, unlike `neighbourScript`'s per-address polling loop. */
const MAC_RESOLVE_READ_TIMEOUT_MS = 20_000;

/**
 * The /24 an address is on ("203.0.113" from "203.0.113.90"), or null when it is not a plain IPv4 literal
 * (a hostname, or an address already carrying a port `neighbourScript`'s own `addressOf` strips first).
 */
export function subnetOf(address: string): string | null {
  if (!IPV4.test(address)) return null;
  return address.split(".").slice(0, 3).join(".");
}

/**
 * Ping every address on the subnet once, in parallel, then dump the WHOLE neighbour table -- not one
 * address's entry the way `neighbourScript` above reads it, because a box that drifted is at an address
 * this file never pinned and so never otherwise asks about.
 */
export function macResolveScript(subnet: string): string {
  if (!/^\d{1,3}(\.\d{1,3}){2}$/.test(subnet)) {
    throw new Error(`macResolveScript: not a /24 prefix, refusing to send it to a shell: ${subnet}`);
  }
  return `for i in $(seq 1 ${LAST_HOST_IN_SUBNET}); do ping -c 1 -W ${MAC_RESOLVE_PING_TIMEOUT_S} `
    + `"${subnet}.$i" >/dev/null 2>&1 & done; wait; ip neigh show`;
}

/**
 * Every entry a bare `ip neigh show` dump carries. FAILED and INCOMPLETE lines have no `lladdr` and are
 * skipped rather than reported with a null MAC -- nothing here needs to say a table ENTRY was absent, only
 * where a MAC currently answers.
 */
export function parseNeighbourTable(stdout: string): { ip: string; mac: string; state: string; }[] {
  const entries: { ip: string; mac: string; state: string; }[] = [];
  for (const line of stdout.split("\n")) {
    const match = line.match(/^(\d{1,3}(?:\.\d{1,3}){3})\s+dev\s+\S+\s+lladdr\s+([0-9a-fA-F:]{11,17})\s+(\S+)\s*$/);
    const mac = match && normaliseMac(match[2]);
    if (match && mac) entries.push({ ip: match[1], mac, state: match[3] });
  }
  return entries;
}

/**
 * Where a MAC that did not answer at its PINNED address is now -- REACHABLE entries only, reusing
 * `linkVerdictOf`'s own rule (#1298) that a cached STALE/DELAY line is not a live answer, and never the
 * pinned address itself, which is exactly the one already failing there.
 *
 *
 * @returns {Map<string, string>} inventory name -> the address it now answers at
 */
export function resolveMovedByMac(candidates: { name: string; host: string; mac: string; }[], table: { ip: string; mac: string; state: string; }[]): Map<string, string> {
  const resolved: Map<string, string> = new Map();
  for (const { name, host, mac } of candidates) {
    const found = table.find((entry) => entry.mac === mac && entry.state === "REACHABLE" && entry.ip !== host);
    if (found) resolved.set(name, found.ip);
  }
  return resolved;
}

/**
 * THE LIVE FALLBACK #2752 ASKS FOR, run over the same ssh channel `askControlPlane` already opens for the
 * per-address read above. DESIGN NOTE, since this row's own Acceptance asked for one: this pings the whole
 * /24 over ssh rather than calling `fleet-discover.ts`'s `scan()` in-process, because `scan()` probes
 * `/health` from wherever ITS OWN process runs, and the entire reason this file shells out for layer 2 at
 * all (`askControlPlane`, above) is that `fleet:status`'s caller is often not on the workers' segment --
 * running `scan()` here would scan the CALLER's subnet, not the fleet's. `normaliseMac` is reused directly
 * from `fleet-discover.ts` (#2667) rather than restated, and the ping-sweep-then-`ip neigh show` shape is
 * the same one that file's `scan()`/ARP read already established, moved onto the control plane's ssh
 * channel here rather than run locally.
 *
 * PAID ONLY WHEN NEEDED: called with an empty list whenever every silent box either reads ON or declares
 * no MAC, so a healthy fleet -- or one with no MACs enrolled -- asks for nothing beyond what #1298 already
 * asks, matching this file's "a healthy fleet pays nothing" rule one level up.
 */
export function resolveMovedByMacLive(candidates: { name: string; host: string; mac: string; }[], { run = spawnSync, controlPlane = controlPlaneFromEnvironment }: { run?: typeof spawnSync; controlPlane?: () => { host: string; key: string; }; } = {}): Map<string, string> {
  const askable = candidates.filter((c) => subnetOf(c.host));
  if (!askable.length) return new Map();
  const subnet = (subnetOf(askable[0].host) as string);
  let target: { host: string; key: string; };
  try {
    target = controlPlane();
  } catch {
    return new Map();
  }
  const result = run("ssh", ["-i", target.key, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no",
    "-o", "ConnectTimeout=10", `root@${target.host}`, macResolveScript(subnet)],
  { encoding: "utf8", timeout: MAC_RESOLVE_READ_TIMEOUT_MS });
  if (result.error || result.status !== 0) return new Map();
  return resolveMovedByMac(askable, parseNeighbourTable(String(result.stdout ?? "")));
}

/**
 * The link-layer lines, printed FIRST, and the gate a fleet write reads -- #1298 as amended, #2752 as
 * narrowed.
 *
 * UNKNOWN GATES EXACTLY AS OFF DOES (`ceo`, 2026-09-13): a write proceeds only when every box that did not
 * answer reads a positive ON, and a HOLD names the OFF boxes and the UNKNOWN boxes in separate lists,
 * because one is a walk to a machine and the other is a better read.
 *
 * A box the #2752 MAC fallback resolved is neither OFF nor UNKNOWN -- it is not gone, its pinned address
 * is just stale -- so it is reported on its own MOVED line and excluded from both HOLD lists. `gate.moved`
 * is only PRESENT when non-empty, so every existing caller's `deepEqual` on `{hold, off, unknown}` still
 * holds for the ordinary case where nothing moved.
 *
 * A box our own power-off switched off (A11-1108) is not among `asked`: it has its own line, never holds, and is in `gate.asleep`, present only as `moved` is.
 *
 * A parked box (A11-1175) is listed and held like any other, and nobody is told to wake it: the advice needs an OFF box that is not parked.
 *
 * @param {{ name: string, link: LinkAnswer, movedTo?: string | null }[]} asked the boxes that did not
 *        answer, with their answers
 */
export function linkLayerReport(asked: { name: string; link: LinkAnswer; movedTo?: string | null; }[], { asleep = [], asleepUnread = null, parked = new Map() }: KnownBoxes = {}): {
    lines: string[]; gate: {
        hold: boolean; off: string[]; unknown: string[];
        moved?: { name: string; movedTo: string; }[];
        asleep?: string[];
    } | null;
} {
  if (!asked.length && !asleep.length) return { lines: [], gate: null };
  const named = asked.map(({ name, link, movedTo }) => ({ name: inventoryName(name), link, movedTo: movedTo ?? null }));
  const moved = named.filter((entry) => entry.movedTo);
  const off = named.filter(({ link, movedTo }) => !movedTo && link.verdict === LINK.OFF).map(({ name }) => name);
  const unknown = named.filter(({ link, movedTo }) => !movedTo && link.verdict !== LINK.OFF && link.verdict !== LINK.ON)
    .map(({ name }) => name);
  const hold = off.length > 0 || unknown.length > 0;
  const asleepNames = asleep.map(({ box }) => box);
  const gateLine = gateLineOf({ off, unknown, moved, asleep: asleepNames, asked: named.length });
  const movedLines = moved.map(({ name, movedTo }) =>
    `MOVED (${name} answers by MAC at ${movedTo}, not its pinned address -- fix inventory.yml and ask for a DHCP reservation)`);
  return {
    lines: [...asleep.map(asleepLine), ...(asleepUnread === null ? [] : [asleepUnreadLine(asleepUnread)]),
      ...named.filter((entry) => !entry.movedTo).map(({ name, link }) => linkLine(name, link)),
      ...movedLines, ...doNotWakeLines([...off, ...unknown], parked), ...(anyToWake(off, parked) ? OFF_ADVICE : []), gateLine],
    gate: { hold, off, unknown, ...(moved.length ? { moved: moved.map(({ name, movedTo }) => ({ name, movedTo: (movedTo as string) })) } : {}),
      ...(asleepNames.length ? { asleep: asleepNames } : {}) },
  };
}

/** The last line: whether a fleet write may go ahead, and what a reader should know about the silent boxes it names. */
function gateLineOf({ off, unknown, moved, asleep, asked }: { off: string[]; unknown: string[]; moved: { name: string; movedTo: string | null; }[]; asleep: string[]; asked: number; }): string {
  const notes = (moved.length ? `; moved by MAC: ${moved.map((m) => `${m.name} -> ${m.movedTo}`).join(", ")}` : "")
    + (asleep.length ? `; asleep: ${asleep.join(", ")}` : "");
  if (off.length || unknown.length) return `fleet write: HOLD — off the network: ${off.join(", ") || "none"}; unknown: ${unknown.join(", ") || "none"}${notes}`;
  return `fleet write: may proceed — ${proceedWords(asked, asleep.length)}${notes}`;
}

/** Why a write may proceed. An asleep box is not on the network, so the line must not say every silent box is. */
function proceedWords(asked: number, asleep: number): string {
  if (!asleep) return "every box that did not answer is ON THE NETWORK, so it is the worker, not the wire";
  return asked ? "every other box that did not answer is ON THE NETWORK, so it is the worker, not the wire" : "the silent boxes are asleep";
}

/** What is known of the boxes without asking the wire. */
type KnownBoxes = { asleep?: AsleepBox[]; asleepUnread?: string | null; parked?: Map<string, Parked>; };

/** The two reads of the wire, and the declared MAC per inventory name for the #2752 fallback below. */
type WireReads = {
  linkRead: (rows: { name: string; url: string; }[]) => LinkAnswers | Promise<LinkAnswers>;
  macRead: (candidates: { name: string; host: string; mac: string; }[]) => Map<string, string> | Promise<Map<string, string>>;
  macByName: Map<string, string>;
};

async function linkLayerFor(rows: WorkerRow[], { linkRead, macRead, macByName }: WireReads, known: KnownBoxes) {
  const silent = rows.filter((row) => row.state === "unreachable");
  if (!silent.length) return linkLayerReport([], known);
  const answers = await linkRead(silent);
  const asked = silent.map((row) => ({
    name: row.name,
    host: addressOf(row.url),
    mac: macByName.get(inventoryName(row.name)) ?? null,
    link: answers.get(row.name) ?? { verdict: LINK.NO_VERDICT, detail: "the read returned nothing for this box" },
  }));
  // #2752: OFF/UNKNOWN at a pinned address is not necessarily a dead box. Paid only for a box that both
  // failed to read ON and declares a MAC, so this is exactly the population #1298's own gate already holds
  // on -- nothing here widens what a healthy fleet, or an un-enrolled one, pays.
  const candidates = asked
    .filter((entry) => entry.link.verdict !== LINK.ON && entry.mac)
    .map((entry) => ({ name: entry.name, host: entry.host, mac: (entry.mac as string) }));
  const movedTo = candidates.length ? await macRead(candidates) : new Map();
  return linkLayerReport(asked.map((entry) => ({ ...entry, movedTo: movedTo.get(entry.name) ?? null })), known);
}

/**
 * What a reader sees first: the link-layer lines for any box that did not answer, THEN the switch's reading
 * of each worker (#3242, beside them: both say where the wire stands), THEN the table -- #1298's "prints that
 * FIRST". A function rather than two writes in `main`, so the order is asserted, not hoped.
 */
export function renderHead(status: { rows: WorkerRow[]; linkLayer: { lines: string[]; }; switch?: { lines: string[]; }; }): string[] {
  const table = renderTable(status.rows);
  const lines = [...status.linkLayer.lines, ...(status.switch?.lines ?? [])];
  if (!lines.length) return table;
  return [...lines.map((line) => `  ${line}`), "", ...table];
}

/**
 * The Windows build each reachable box reported, keyed by the guest's URL, whether or not they agree (#5106).
 *
 * `fleetConsistency` names a `windowsBuild` value only where two boxes differ or one did not report, so a fleet that
 * agrees has NO drift entry and its build is not on the status at all. That made "every box on one real build" and
 * "every box on the `unknown` placeholder" the same silence, and `fleet-build-incident.ts` closed an open incident on
 * the second. The value is passed through as the worker sent it, placeholder included: whether `unknown` is a build is
 * the reader's question, not this one's. `null` is a box that answered without reporting one, which is not the same
 * claim as the placeholder (an older worker, or no `environment` at all), and an unreachable box is not here.
 */
export function windowsBuildsOf(guests: { worker: string, environment?: { windowsBuild?: unknown } | null }[]): Record<string, string | null> {
  return Object.fromEntries(guests.map((guest) => [guest.worker, reportedString(guest.environment?.windowsBuild)]));
}

/**
 * The Edge version each reachable box reported, keyed by the guest's URL, whether or not they agree (#5660).
 *
 * The same seam as `windowsBuildsOf`, for the same reason: `browserVersion` is MUST_MATCH, so `mismatches` names it only where boxes DIFFER from each
 * other. A fleet that agrees on the WRONG Edge has no drift entry, and the pin (`worker_edge_version`) is a different question from agreement: every
 * box can read one value and none of them the pinned one. The watch compares these readings to the pin, so the value is what each box said about
 * itself and never the pin file's. `null` is a box that answered without reporting one.
 */
export function browserVersionsOf(guests: { worker: string, environment?: { browserVersion?: unknown } | null }[]): Record<string, string | null> {
  return Object.fromEntries(guests.map((guest) => [guest.worker, reportedString(guest.environment?.browserVersion)]));
}

const reportedString = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

/** The `fleet BUILD SPLIT` field that reads `/health.code`, named once for the reading and for the advice that branches on it. */
const WORKER_CODE: DriftField = "Worker code";

/**
 * THE BUILD SPLIT: one Edge, one NVDA and one Windows build and one worker code across the fleet, and the Edge updater held on every box (A11-183, A11-204).
 *
 * `fleetConsistency` already compares `browserVersion` and `screenReaderVersion` (MUST_MATCH) and the lab's capture gate refuses on them, but the
 * command that describes the fleet printed a split as one more mismatch line and exited 0, and `windowsBuild` and the updater's guard were
 * REPORTED_ONLY: a fleet could sit split three ways on Edge (155.0.4283.45, .62 and 156) while this command said nothing a script could stop on.
 * So this reads each reachable box's OWN value for the fields, keyed by inventory name, and groups the boxes by value.
 *
 * The worker code is the fourth field (A11-204): the top-level `/health.code`, the hash `deploy.yml` reads back, not part of `/health.environment`.
 * It used to print only as a column and a `fleet SPLIT` line that named no box and exited 0, and a box left on the orphaned laid worker (v0.9.0 on
 * a11y-worker-11, a fleet part-way to the pinned release) took captures that no other box could match.
 *
 * - More than one value on a field is a split, and a reachable box that reports none is `unreported` and also fails: a field nobody reported is
 *   not agreement (#1997, #2019). An unreachable box is no reading and is not a split; `reachable` already says it did not answer.
 * - The guard (`edgeUpdaterGuard.state`) fails on anything but `ok`, one box and one state at a time: `absent` (the worker reports no guard record),
 *   `stale`, `drift` and `unknown` are an updater that is not held. A worker that sends NO `edgeUpdaterGuard` at all predates the field (code deployed
 *   before it): its updater is unread, which is named but is not this check's failure, because the Edge version split above catches the updater's
 *   effect on every box and a deploy gap would otherwise hold the fleet for a cause that is not the updater (`REPORTED_ONLY` says the same, #5021).
 * - The boxes are named by inventory name, not by URL, so the line can be read and acted on.
 */
export type FieldReading = { field: string; values: Record<string, string[]>; unreported: string[]; split: boolean; };
export type BuildSplit = {
  failed: boolean;
  fields: FieldReading[];
  updater: { held: boolean; notHeld: { box: string; state: string; }[]; unread: string[]; };
  lines: string[];
};

/** What one reachable box reported: its `/health.environment`, and the top-level `code`, which is not in it. */
type BoxHealth = { box: string; environment: Record<string, unknown> | undefined; code: unknown; };

/** The guest's desktop as `<width>x<height>`. "unknown" is the worker's word for a desktop it could not read: no reading. */
const displayModeOf = ({ environment }: BoxHealth): unknown => (environment?.displayMode === "unknown" ? undefined : environment?.displayMode);

/** The builds that must agree, and where in a box's `/health` each one is reported. */
const BUILD_FIELDS: { field: DriftField; read: (health: BoxHealth) => unknown; }[] = [
  { field: "Edge", read: ({ environment }) => environment?.browserVersion },
  { field: "NVDA", read: ({ environment }) => environment?.screenReaderVersion },
  { field: "Windows", read: ({ environment }) => environment?.windowsBuild },
  { field: WORKER_CODE, read: ({ code }) => code },
  { field: "Display", read: displayModeOf },
];

const GUARD_HELD = "ok";

/** The guard's state as the box reported it: the record's `state`, or the bare string an old worker sends; `null` for a worker that sent no word at all. */
function guardStateOf(environment: Record<string, unknown> | undefined): string | null {
  const guard = environment?.edgeUpdaterGuard;
  if (typeof guard === "string" && guard !== "") return guard;
  const state = (guard as { state?: unknown } | null | undefined)?.state;
  return typeof state === "string" && state !== "" ? state : null;
}

const describeGroups = (values: Record<string, string[]>, unreported: string[]) =>
  [...Object.entries(values).map(([value, boxes]) => `${value} on ${boxes.join(", ")}`),
    ...(unreported.length > 0 ? [`unreported on ${unreported.join(", ")}`] : [])].join("; ");

/** The boxes that answered, by inventory name in numeric order. An unreachable box is no reading, and is not here. */
function reachableBoxes(probes: WorkerProbe[]): BoxHealth[] {
  return probes.filter((probe) => probe.reachable)
    .map((probe): BoxHealth => ({ box: inventoryName(probe.name), environment: probe.health?.environment, code: probe.health?.code }))
    .sort((a, b) => a.box.localeCompare(b.box, "en", { numeric: true }));
}

export function buildSplitOf(probes: WorkerProbe[]): BuildSplit {
  const reachable = reachableBoxes(probes);
  const fields = BUILD_FIELDS.map(({ field, read }) => {
    const values: Record<string, string[]> = {};
    const unreported: string[] = [];
    for (const health of reachable) {
      const value = reportedString(read(health));
      if (value === null) unreported.push(health.box);
      else (values[value] ??= []).push(health.box);
    }
    return { field, values, unreported, split: Object.keys(values).length > 1 || unreported.length > 0 };
  });
  const guards = reachable.map(({ box, environment }) => ({ box, state: guardStateOf(environment) }));
  const unread = guards.filter(({ state }) => state === null).map(({ box }) => box);
  const notHeld = guards.flatMap(({ box, state }) => (state !== null && state !== GUARD_HELD ? [{ box, state }] : []));
  const failed = fields.some(({ split }) => split) || notHeld.length > 0;
  return { failed, fields, updater: { held: notHeld.length === 0, notHeld, unread },
    lines: buildSplitLines({ fields, notHeld, unread, boxes: reachable.length }) };
}

function buildSplitLines({ fields, notHeld, unread, boxes }: {
  fields: FieldReading[]; notHeld: { box: string; state: string; }[]; unread: string[]; boxes: number;
}): string[] {
  if (boxes === 0) return [];
  const split = fields.filter((field) => field.split);
  const lines = split.map(({ field, values, unreported }) => `fleet BUILD SPLIT — ${field}: ${describeGroups(values, unreported)}`);
  if (notHeld.length > 0) lines.push(`fleet Edge updater NOT HELD — ${notHeld.map(({ box, state }) => `${box} ${state}`).join(", ")}`);
  if (split.length === 0 && notHeld.length === 0) {
    lines.push(`fleet builds AGREE — ${fields.map(({ field, values }) => `${field}: ${describeGroups(values, [])}`).join("; ")}; Edge updater held on ${boxes - unread.length} of ${boxes}`);
  } else if (split.length < fields.length) {
    // The fields that DO agree are still said, beside the ones that do not: a reader of a failing line should see that the Edge reading was made and
    // came back as one value, not infer it from its absence.
    lines.push(`fleet builds agree on — ${fields.filter((field) => !field.split).map(({ field, values }) => `${field}: ${describeGroups(values, [])}`).join("; ")}`);
  }
  if (unread.length > 0) lines.push(`fleet Edge updater UNREAD (not a failure) — ${unread.join(", ")} send no edgeUpdaterGuard: their worker code predates it`);
  return lines;
}

/**
 * What each field's remedy is, said once for the split between boxes and for the drift from the manifest. NONE OF THEM FOLLOWS THE NEWEST BUILD (A11-205):
 * the manifest says which build the fleet is on, so a box that differs is put on THAT, and a build moves only when a person edits the manifest and
 * upgrades the whole fleet.
 */
const REMEDY: Record<DriftField, string> = {
  Display: "  Display: `pnpm run fleet:provision -- --limit=<box>` puts the box's desktop back on `worker_display_mode` (`ansible/roles/worker/defaults/main.yml`); "
    + "a page below a width serves its narrow layout, so a capture from a box on another display is a capture of another page.",
  Edge: "  Edge: `npm run fleet:provision` installs the manifest's Edge (`edge` in `deploy-pins.json`); run it across the WHOLE fleet.",
  Windows: "  Windows: `npm run fleet:patch` moves a box's build; a box whose CPU the manifest's release does not support stays where it is, and stays named here.",
  NVDA: "  NVDA: `npm run fleet:provision` installs the build the core's lockfile carries (`nvda` in `deploy-pins.json` names it); run it across the WHOLE fleet.",
  "Worker code": "  Worker code: run `npm run fleet:deploy` across the WHOLE fleet (it is idempotent). A box that fails the deploy's read-back is stopped on, "
    + "and its `a11ysrv` action is read: the registered launcher decides which code a restart or a reboot starts.",
};

/**
 * What to DO about a build split, or "" when there is none. The line says captures stop: an oracle on two builds measures noise (ADR 0047,
 * precondition 2). The remedy is the manifest's build on every box (`REMEDY`), never the newest.
 */
export function buildSplitAdvice(split: BuildSplit): string {
  if (!split.failed) return "";
  const differs = (name: string) => split.fields.some(({ field, split: isSplit }) => field === name && isSplit);
  const advice = ["  Captures stop while the boxes differ from each other: an oracle on two builds measures noise."];
  for (const field of DRIFT_FIELDS) if (differs(field)) advice.push(REMEDY[field]);
  if (!split.updater.held) {
    advice.push("  Edge updater: it is not held, so a box can move on its own. `npm run fleet:provision` lays the guard again and proves it runs.");
  }
  return `${advice.join("\n")}\n`;
}

/**
 * ONE MANIFEST, EVERY BOX COMPARED WITH IT (A11-205).
 *
 * `buildSplitOf` compares boxes with EACH OTHER, so a fleet that drifted together, or sat on the wrong build from the day it was provisioned, reads as
 * clean. This compares each reachable box's own Windows build, Edge, NVDA and worker code with `deploy-pins.json` and names every difference: the box,
 * the field, what the box has and what the manifest wants.
 *
 * - A reachable box that reports no value for a field is a difference too, with `has: null`: a field nobody reported is not agreement (#1997, #2019).
 * - An unreachable box is no reading, as in `buildSplitOf`: it did not answer, and it is not a difference.
 * - NO PER-BOX EXCEPTION. A box whose CPU cannot run the manifest's Windows release differs until a person decides what becomes of it (ADR 0001).
 * - A manifest that cannot be read, or whose worker code cannot be derived, FAILS the check with its reason rather than comparing nothing: a check with
 *   no expectation would pass every box.
 */
export type Difference = { box: string; field: DriftField; has: string | null; wants: string; /** The ticket whose trial made it on purpose (A11-835). */ trial?: string; };
export type FleetDrift = {
  failed: boolean;
  /** What the manifest wants of every box, or `null` when it could not be read. */
  expected: ExpectedFleet | null;
  /** Why `expected` is `null`. */
  unreadable: string | null;
  differences: Difference[];
  lines: string[];
};

export type Expectation = { expected: ExpectedFleet; } | { unreadable: string; };

export function driftOf(probes: WorkerProbe[], expectation: Expectation): FleetDrift {
  const reachable = reachableBoxes(probes);
  if ("unreadable" in expectation) {
    return { failed: true, expected: null, unreadable: expectation.unreadable, differences: [],
      lines: [`fleet OFF THE MANIFEST — cannot compare ${reachable.length} reachable box(es): ${expectation.unreadable}`] };
  }
  const { expected } = expectation;
  const readers = DRIFT_FIELDS.map((field) => {
    const build = BUILD_FIELDS.find((candidate) => candidate.field === field);
    // A field the manifest wants and no reader reads would report every box as `unreported`; that is a defect in this file, not a finding about a box.
    if (build === undefined) throw new Error(`fleet-status reads no "${field}" from a box, so it cannot be compared with the manifest`);
    return build;
  });
  const differences = reachable.flatMap((health) => readers.flatMap(({ field, read }): Difference[] => {
    const has = reportedString(read(health));
    return has === expected[field] ? [] : [{ box: health.box, field, has, wants: expected[field] }];
  }));
  const lines = differences.map(({ box, field, has, wants }) =>
    `fleet OFF THE MANIFEST — ${box} ${field} ${has === null ? "unreported" : `has ${has}`}, the manifest wants ${wants}`);
  if (differences.length === 0 && reachable.length > 0) {
    lines.push(`fleet on the manifest — ${DRIFT_FIELDS.map((field) => `${field}: ${expected[field]}`).join("; ")}; all ${reachable.length} boxes that answered`);
  }
  return { failed: differences.length > 0, expected, unreadable: null, differences, lines };
}

/**
 * What to DO about a box that is off the manifest, or "" when none is. The fields the boxes also disagree on are already advised by `buildSplitAdvice`
 * and are not said twice.
 */
export function driftAdvice(drift: FleetDrift, split: BuildSplit): string {
  if (!drift.failed) return "";
  if (drift.unreadable !== null) {
    return "  No box can be shown to be on the manifest, so captures stop. Check `deploy-pins.json`, and that the pinned layers are installed (`pnpm install --frozen-lockfile`).\n";
  }
  const advice = ["  Captures stop until every box is on the manifest (`deploy-pins.json`): nothing on a box moves itself, and the manifest does not follow the newest "
    + "build. A build changes only when a person edits the manifest and upgrades the whole fleet."];
  const advised = new Set(split.fields.filter(({ split: isSplit }) => isSplit).map(({ field }) => field));
  for (const field of DRIFT_FIELDS) {
    if (drift.differences.some((difference) => difference.field === field) && !advised.has(field)) advice.push(REMEDY[field]);
  }
  return `${advice.join("\n")}\n`;
}

/** The trial records the control plane holds, or why they could not be read. Never throws, for the reason `probeWorker` does not. */
export function readTrialsLive({ run = spawnSync, controlPlane = controlPlaneFromEnvironment }: { run?: typeof spawnSync; controlPlane?: () => { host: string; key: string; }; } = {}): TrialsRead {
  let target: { host: string; key: string; };
  try { target = controlPlane(); } catch (error) { return { unreadable: `this shell was never told where the control plane is (${String((error as Error).message ?? error).split(" -- ")[0]})` }; }
  const result = run("ssh", ["-i", target.key, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=10", `root@${target.host}`, readTrialsCommand()],
    { encoding: "utf8", timeout: NEIGHBOUR_READ_TIMEOUT_MS });
  const failed = failedRead(result);
  if (failed) return { unreadable: failed.detail };
  return parseTrials(String(result.stdout ?? ""));
}

/** An owner's fleet jobs as `fleet job list --label <owner> --json` prints them, or null when the job service could not be asked. */
export async function readOwnerJobsLive(owner: string): Promise<OwnerJob[] | null> {
  let out = "";
  const code = await fleetCli(["job", "list", "--label", owner, "--json"], { ...fleetCliDeps(), out: (text) => { out += text; }, err: () => {} });
  if (code !== 0) return null;
  try { const rows = JSON.parse(out) as unknown; return Array.isArray(rows) ? (rows as OwnerJob[]) : null; } catch { return null; }
}

/** The idle trial boxes and who waits (A11-1092), as `fleet trial idle --json` answers. A control plane one version behind refuses the command, and that is said. */
export async function readTrialIdleLive({ cli = fleetCli, deps = fleetCliDeps() }: { cli?: typeof fleetCli; deps?: ReturnType<typeof fleetCliDeps> } = {}): Promise<TrialIdleRead> {
  let out = "";
  let err = "";
  const code = await cli(["trial", "idle", "--json"], { ...deps, out: (text) => { out += text; }, err: (text) => { err += text; } });
  if (code !== 0) return { unread: err.trim().split("\n")[0] || `fleet trial idle exited ${code}` };
  try {
    const { boxes, unread } = JSON.parse(out) as { boxes?: unknown; unread?: unknown };
    return Array.isArray(boxes) ? { boxes: boxes as Extract<TrialIdleRead, { boxes: unknown }>["boxes"] } : { unread: String(unread ?? "fleet trial idle answered no boxes") };
  } catch (cause) {
    return { unread: `fleet trial idle did not answer JSON (${(cause as Error).message})` };
  }
}

/**
 *   injectable ONLY so a
 *   test can drive THIS FUNCTION rather than the pure one below it. #1029's defect was never inside
 *   `consistencyVerdict` -- both halves were computed here and never crossed -- so a test that drives only
 *   the verdict holds the function and leaves the CALL unheld, which is where the 19.7 hours happened.
 *   Production passes nothing and the defaults are the real probes.
 */
export async function fleetStatus(deps?: {
        workers?: () => { name: string; url: string; mac?: string; parked?: Parked; }[];
        probe?: (worker: { name: string; url: string; }) => Promise<WorkerProbe>;
        linkRead?: (rows: { name: string; url: string; }[]) => LinkAnswers | Promise<LinkAnswers>;
        macRead?: (candidates: { name: string; host: string; mac: string; }[]) => Map<string, string> | Promise<Map<string, string>>;
        /**
         * The power-off's stamps and the wake proofs (A11-1108), asked only when a box is silent. Absent, a silent box is `unreachable`: the sweep and the
         * drift watch need that word, because the sweep's wake is what finds a box that no longer comes up.
         */
        asleepRead?: () => AsleepRead | Promise<AsleepRead>;
        switchRead?: (workers: { name: string; url: string; mac?: string; }[]) =>
            import("./fleet-switch.ts").SwitchReport | Promise<import("./fleet-switch.ts").SwitchReport>;
        /** What the manifest wants of every box. Absent, it is `deploy-pins.json` and the pinned worker release (`readExpectedFleet`). */
        expected?: () => ExpectedFleet | Promise<ExpectedFleet>;
        /** The trial records on the control plane (A11-731). */
        trialsRead?: () => TrialsRead | Promise<TrialsRead>;
        /** An owner's fleet jobs, or null when the job service cannot be asked. */
        ownerJobs?: (owner: string) => OwnerJob[] | null | Promise<OwnerJob[] | null>;
        /** The idle trial boxes and who waits (A11-1092), asked only when some box is on trial. Absent, nothing is said of them: the sweep and the drift check have no use for it. */
        trialIdle?: () => TrialIdleRead | Promise<TrialIdleRead>;
        now?: () => number;
        /** The sweep's record of how long each box has been unreachable or off the build (A11-735). Absent, it is read from the control plane. */
        sinceRead?: () => SinceRead | Promise<SinceRead>;
    }) {
  const workers = (deps?.workers ?? fleetToProbe)();
  const probe = deps?.probe ?? probeWorker;
  // Called with the worker alone: `map` would pass its index as probeWorker's options (#4944).
  const probes = await Promise.all(workers.map((worker) => probe(worker)));
  const { rows, asleep, asleepUnread } = await withAsleep(summarise(probes), workers, deps?.asleepRead);
  // #2752: the inventory NAME (not the `name  address` row shape) is the key both sides agree on --
  // `linkLayerFor` strips the same way via `inventoryName` before it looks a box up here.
  const macByName = new Map(workers.filter((w) => w.mac).map((w) => [inventoryName(w.name), (w.mac as string)]));
  // #1298: only the boxes that did not answer are asked about at LAYER 2, so a healthy fleet pays nothing.
  const linkLayer = await linkLayerFor(rows, { linkRead: deps?.linkRead ?? readLinkLayer, macRead: deps?.macRead ?? resolveMovedByMacLive, macByName }, { asleep, asleepUnread, parked: parkedByBox(workers) });
  // #3242: the switch is asked about EVERY worker, not only the silent ones -- a box that answers /health on a
  // port that is not its own is exactly what the neighbour table cannot say. It never throws and never
  // changes `reachable`, so a switch that does not answer cannot hide the capture-port reading above.
  const switchReading = await (deps?.switchRead ?? readSwitchLive)(workers);
  const expectation = await expectationOf(deps?.expected ?? readExpectedFleet);
  const { drift, ...trials } = await trialsOf(deps, driftOf(probes, expectation));
  const parked = parkedBoxes(workers, rows);
  const since = withoutParked(await sinceOf(deps, withoutTrialDifferences({ rows, drift })), parked);
  const guests = probes
    .filter((p) => p.reachable)
    // `policy: undefined`, not null. `fleetConsistency` takes `policy?: Record<string, unknown>` -- an
    // OPTIONAL field, meaning "this probe did not collect one", which is exactly true here since
    // `/health` carries no policy block. `null` would be a claim that it collected an empty policy.
    .map((p) => ({ worker: p.url, environment: p.health?.environment, policy: undefined }));
  const { consistent, mismatches, compared, fields, reportedOnly } = fleetConsistency(guests);
  // WHICH CODE EACH BOX SERVES, COMPARED — the column has been printed since this file existed and
  // nothing ever read it. A fleet part-way through a deploy shows two hashes, and that is the ONLY
  // symptom it has: `consistent` above cannot see it, because `workerCode` is deliberately outside
  // `fleet-consistency`'s MUST_MATCH (that answers "is this evidence still valid", a different question).
  //
  // Measured 2026-09-05: a deploy was killed mid-`Reboot`, leaving some boxes on the new code and one
  // unreachable, and NOTHING said so. It surfaced when the next capture refused with `10 stale worker(s)`
  // — the safety net working, one step too late. A split is a fact about the fleet and this is the
  // command that describes the fleet.
  // Kept in `--json` for scripts that read it; the human line is `buildSplit`'s `Worker code` field (A11-204), which names the boxes.
  const codes = [...new Set(rows.map((r) => r.code).filter(Boolean))];
  // `comparedAgree`, not `consistent`: the field says agreement AMONG THE COMPARED SET, and a bare
  // `consistent: true` over nine of ten is the exact misreading #920 is about, one serialisation away.
  // `verdict` is the answer; this is one of its inputs.
  // `rows` carries each box's `stateOf`, which this verdict had no way to see until #1029. Passing it
  // is the whole fix: the two halves were both computed here and never crossed.
  // `fields` is the same crossing one axis over (#1997): the coverage was computed here and never
  // reached the verdict, so a field no guest reported was indistinguishable from one they all agree on.
  // `reportedOnly` is the third crossing of the same seam (#2063): compared here, named on the verdict,
  // and read by no gate. A fleet split on `displayAdapter` is a fact this command is FOR, and it was the
  // one fact the headline could not see. `nodeVersion` was the other member and the example this comment
  // named; #2170 graduated it to `MUST_MATCH` once the fleet converged on the pin, so it now reaches the
  // headline through `mismatches` instead.
  const verdict = consistencyVerdict({ consistent, compared, total: workers.length, mismatches, rows,
    fields, reportedOnly });
  return { rows, asleep, asleepUnread, linkLayer, switch: switchReading, comparedAgree: consistent, verdict, mismatches, codes, compared, fields,
    reportedOnly, windowsBuilds: windowsBuildsOf(guests), browserVersions: browserVersionsOf(guests), buildSplit: buildSplitOf(probes), drift, since, parked, trials: trials.statuses, trialLines: trials.lines, trialsUnread: trials.unread, trialIdleUnread: trials.idleUnread, reachable: guests.length, total: workers.length,
    // DEPRECATED, kept one release for scripts reading `fleet:status --json` from outside this repo.
    //
    // Removing it outright fails SILENTLY: `undefined` is falsy, so `if (status.consistent)` would read
    // every fleet as inconsistent and nothing would throw. So it stays -- but it does NOT alias
    // `comparedAgree`, which would keep the exact misreading #920 fixes. It carries the CORRECTED answer:
    // true only when every box in the inventory was compared and they agree. A legacy consumer gets the
    // fix without changing a line, which is the one thing a compatibility field should do.
    consistent: verdict.state === "CONSISTENT" };
}

/** The rows with each box our own power-off switched off marked `asleep`, and why that could not be told (A11-1108). */
async function withAsleep(rows: WorkerRow[], workers: { name: string; parked?: Parked }[], read: (() => AsleepRead | Promise<AsleepRead>) | undefined):
  Promise<{ rows: WorkerRow[]; asleep: AsleepBox[]; asleepUnread: string | null }> {
  if (!read || !rows.some((row) => row.state === "unreachable")) return { rows, asleep: [], asleepUnread: null };
  const records = await read();
  if ("unreadable" in records) return { rows, asleep: [], asleepUnread: records.unreadable };
  const parked = new Set(workers.filter((worker) => worker.parked).map((worker) => inventoryName(worker.name)));
  const asleep: AsleepBox[] = [];
  const marked = rows.map((row) => {
    const box = inventoryName(row.name);
    const since = asleepSince({ name: box, answered: row.state !== "unreachable", parked: parked.has(box) }, records);
    if (since === null) return row;
    asleep.push({ box, since });
    return { ...row, state: "asleep", asleepSince: since };
  });
  return { rows: marked, asleep, asleepUnread: null };
}

/** The parked workers by inventory name, from inventory workers or from status rows. */
export const parkedByBox = (workers: { name: string; parked?: Parked }[]): Map<string, Parked> =>
  new Map(workers.flatMap(({ name, parked }) => (parked ? [[inventoryName(name), parked]] : [])));

/** `fleet:status --json`'s `parked`: every parked box asked, and whether it answered. */
function parkedBoxes(workers: { name: string; parked?: Parked }[], rows: { name: string; state: string }[]): ParkedBox[] {
  return workers.flatMap(({ name, parked }) => {
    if (!parked) return [];
    const box = inventoryName(name);
    // A parked box is never `asleep` (`asleepSince`), so `unreachable` is its only silent state.
    const answering = rows.some((row) => inventoryName(row.name) === box && row.state !== "unreachable");
    return [{ box, ...parked, answering }];
  });
}

/** A parked box is waiting for a person already, so it is not also overdue. The sweep's record is left as it is: unparked and still silent, it alerts with its true start. */
function withoutParked(since: ReturnType<typeof sinceReport>, parked: ParkedBox[]): ReturnType<typeof sinceReport> {
  const names = new Set(parked.map(({ box }) => box));
  return { ...since, overdue: since.overdue.filter(({ box }) => !names.has(box)) };
}

/** The sweep's record crossed with this reading (A11-735): `fleet:status --json`'s `since`. */
async function sinceOf(deps: Parameters<typeof fleetStatus>[0], reading: Parameters<typeof sinceReport>[1]) {
  const read = deps?.sinceRead ?? readSinceLive;
  return sinceReport(await read(), reading, new Date((deps?.now ?? Date.now)()));
}

/**
 * THE TRIALS ON THE BOXES (A11-731), each with its owner and whether anybody still owns it. A record that cannot be read is named, never read as "no trials"; an owner whose jobs
 * cannot be read is "owner unread", never "owned". `drift` comes back with each difference such a trial made marked, and as strict as it was (A11-835). `fleet:status --json` carries `trials: [{ box, owner, release, startedAt, owned, unownedSince, ... }]`.
 */
async function trialsOf(deps: Parameters<typeof fleetStatus>[0], drift: FleetDrift) {
  const read = deps?.trialsRead ?? readTrialsLive;
  const jobs = deps?.ownerJobs ?? readOwnerJobsLive;
  const now = (deps?.now ?? Date.now)();
  const records = await read();
  if ("unreadable" in records) return { statuses: [], lines: [trialsUnreadLine(records.unreadable)], unread: records.unreadable, idleUnread: null as string | null, drift };
  const owners = [...new Set(records.records.map((record) => record.owner))];
  const answers = new Map<string, OwnerJob[] | null>();
  for (const owner of owners) answers.set(owner, await jobs(owner));
  const reading: TrialReading = { trials: records, jobsOf: (owner) => answers.get(owner) ?? null };
  const idle = await idleOfTrials(records.records.length, deps?.trialIdle);
  const statuses = trialStatuses({ records: records.records, jobsOf: reading.jobsOf, now, idle });
  const idleUnread = idle && "unread" in idle ? idle.unread : null;
  const { differences } = excuseTrials({ differences: drift.differences, manifestCode: drift.expected?.["Worker code"] ?? null, reading, now });
  const lines = [...trialLines(statuses, now), ...(idleUnread === null ? [] : [trialIdleUnreadLine(idleUnread)])];
  return { statuses, lines, unread: null as string | null, idleUnread, drift: { ...drift, differences } };
}

/** Which trial boxes are idle and who waits, asked only when some box is on trial; null when nothing is asked. */
async function idleOfTrials(onTrial: number, read: (() => TrialIdleRead | Promise<TrialIdleRead>) | undefined): Promise<TrialIdleRead | null> {
  return onTrial && read ? await read() : null;
}

/** The manifest's expectation, or why there is none: a read that throws is a result the drift check reports, and does not take the whole report down. */
async function expectationOf(read: () => ExpectedFleet | Promise<ExpectedFleet>): Promise<Expectation> {
  try {
    return { expected: await read() };
  } catch (cause) {
    return { unreadable: cause instanceof Error ? cause.message : String(cause) };
  }
}

/**
 * The closing advice under an INCONSISTENT verdict, chosen by WHICH field disagreed (#2661).
 *
 * NAME THE REMEDY, not just the state. A reader who has not read the runbook cannot get from
 * "browserVersion differs" to "re-provision the WHOLE fleet, never one box", and the difference
 * matters: `provisionRevision` is a capture CACHE KEY and a MUST_MATCH field, so a single box
 * provisioned alone gets a stamp its peers lack and splits the fleet further. That is why
 * `--serial=0` is right here and wrong almost everywhere else.
 *
 * `browserProfile` is the exception: provisioning cannot converge it. `readOrStampProfileIdentity`
 * stamps a profile provisioning created with a fresh UUID, and `bespoke.yml` forbids relabelling it
 * `adopted`, so re-provisioning five cold boxes beside ten adopted ones reproduces the mismatch. The
 * advice then names the ruling (#2654) instead of sending the reader round a loop that cannot end.
 * Any OTHER field disagreeing alongside it keeps today's advice, because that part IS convergeable.
 */
export function inconsistentAdvice(mismatches: { field: string; }[]): string {
  const notInterchangeable = "  These guests are NOT interchangeable for capture, so a corpus run must not start: two\n"
    + "  workers on different values would share a cache key while producing different evidence.\n";
  const onlyProfile = mismatches.length > 0 && mismatches.every(({ field }) => field === "browserProfile");
  if (onlyProfile) {
    return notInterchangeable
      + "  Only `browserProfile` differs, and the profiles differ by ORIGIN: provisioning cannot equalise\n"
      + "  them (a profile it creates gets its own UUID, never `adopted`), so re-provisioning will not fix\n"
      + "  this. Per the ruling on #2654, a cold profile is a separate class until it is measured equal\n"
      + "  to the adopted ones; keep those boxes out of the capture set rather than re-provisioning.\n";
  }
  return notInterchangeable
    + "  Re-provision the WHOLE fleet together — `npm run fleet:provision -- --serial=0`. Never one\n"
    + "  box alone: a lone re-provision splits the fleet rather than converging it.\n";
}

/** Exit code of `fleet:status`: how it ended, for a script that stops on it (`fleet:converge`, a runbook's `set -e`). */
export const EXIT = Object.freeze({ OK: 0, NOTHING_ANSWERED: 1, BUILD_SPLIT: 3 });

/**
 * 1 when nothing answered. Every worker being down is a fault; ONE being down is not, because a run evicts a dead worker and carries on, the same
 * rule doctor applies. 3 when the boxes that answered are split on Edge, NVDA, the Windows build or the worker code, or the Edge updater is not held on one, or
 * any box differs from `deploy-pins.json` (`drift`, A11-205): the code `capture-fleet-guard` already uses to refuse an inconsistent fleet, so captures stop on all.
 */
export function exitCodeOf(status: { reachable: number; buildSplit: BuildSplit; drift: FleetDrift; }): number {
  if (status.reachable === 0) return EXIT.NOTHING_ANSWERED;
  return status.buildSplit.failed || status.drift.failed ? EXIT.BUILD_SPLIT : EXIT.OK;
}

async function main() {
  const status = await fleetStatus({ trialIdle: readTrialIdleLive, asleepRead: readAsleepLive });
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
  } else {
    process.stdout.write(`\n${renderHead(status).join("\n")}\n\n`);
    // "reachable" said more than it measured. This probes ONE channel — HTTP :8765 — and a worker can serve
    // it perfectly while being unmanageable: on 2026-08-23 all four reported reachable and CONSISTENT while
    // `ansible-playbook deploy.yml` answered UNREACHABLE on every one, because the tailnet ACL grants
    // tcp:8765 and not tcp:22. Nothing here was wrong; the word invited a conclusion it does not support,
    // and an afternoon went into diagnosing a fleet that was healthy.
    process.stdout.write(`  ${status.reachable}/${status.total} serving /health (the capture channel)\n`);
    if (status.reachable === status.total) {
      process.stdout.write("  This says nothing about whether you can DEPLOY to them — that is SSH, and it "
        + "is\n  a separate channel with separate access. `npm run worker:code` compares what they serve\n"
        + "  against this checkout.\n");
    }
    // THE VERDICT CARRIES ITS OWN DENOMINATOR (#920), so it prints whatever the count is — including 0
    // and 1, which the old `reachable >= 2` gate silenced. A verdict the reader never sees is not safer.
    process.stdout.write(`  ${status.verdict.line}\n`);
    if (status.verdict.state === "INCONSISTENT") {
      process.stdout.write(inconsistentAdvice(status.mismatches));
    }
    for (const line of status.buildSplit.lines) process.stdout.write(`  ${line}\n`);
    process.stdout.write(buildSplitAdvice(status.buildSplit));
    for (const line of status.drift.lines) process.stdout.write(`  ${line}\n`);
    process.stdout.write(driftAdvice(status.drift, status.buildSplit));
    for (const line of sinceReportLines(status.since, new Date())) process.stdout.write(`  ${line}\n`);
    for (const line of parkedLines(status.parked)) process.stdout.write(`  ${line}\n`);
    for (const line of status.trialLines) process.stdout.write(`  ${line}\n`);
    const degraded = degradedAdvice(status.rows);
    if (degraded) process.stdout.write(degraded);
    const warming = warmingAdvice(status.rows);
    if (warming) process.stdout.write(warming);
  }
  await exitWhenFlushed(exitCodeOf(status));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
