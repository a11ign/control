// @ts-check
/**
 * Run a lab job, after checking the fleet is running this checkout — for CAPTURE-BEARING jobs only.
 *
 * ## The round trip this closes
 *
 * `npm run lab:job -- -e job=capture-acceptance` used to be a bare `ansible-playbook` call. It dispatches
 * to the LAB over the `a11y-pve` key, the lab starts the job, the job's own script runs
 * `assertFleetRunsThisCheckout` — and THIRTY SECONDS LATER it dies with `10 stale worker(s)`, telling you
 * to run `fleet:deploy`. The check is correct and its message is good; it runs one round trip too late.
 * Twice in one day: worker files merged, a capture dispatched, a wait, a refusal.
 *
 * CLAUDE.md already names the asymmetry that causes it — `lab:pipeline` carries `fleet: true` and ships
 * the ref to the workers before dispatching, and `lab:job` structurally cannot, because only the control
 * plane holds both credentials (ADR 0012). So the job route depends on a human remembering a
 * prerequisite, which is this repo's own definition of a thing that does not happen.
 *
 * This asks the SAME question the late check asks, before dispatching anything: an HTTP request to every
 * worker's `/health`, reachable from wherever `lab:job` is run — no SSH, no control-plane key, so it works
 * on a laptop, which is where the mistake gets made.
 *
 * ## Which jobs, and why not all of them
 *
 * Refusing every job would make `rules-gate` or `train` — neither of which touches a worker — need a
 * healthy fleet they never use, and a check that fires where the risk is not gets routed around with the
 * override until the override is the habit. Refusing too narrowly means the forgotten job is the one that
 * slips through, so `captureBearingJobs` DERIVES the set from the catalogue rather than naming it: every
 * job whose `setenv` sets `A11Y_WORKERS` from `lab_fleet_workers` is one that dispatches real captures
 * across the whole fleet, and that is exactly the set `worker-code-check.test.ts` already protects one
 * layer down via `CORPUS_WRITERS` — `capture`, `capture-only`, `capture-real-pages`, `capture-acceptance`,
 * `capture-acceptance-2` run one of those scripts directly, and `retrain`/`everything` reach it through
 * their own step lists (`retrain-pipeline.mjs`'s `STEPS` names `training:capture` as its second stage).
 *
 * Deliberately EXCLUDED: `stability`/`gate-stability` (one named worker, a diagnostic gate, never a
 * permanent corpus write) and `evidence-check` (also a diagnostic — it drives real captures to compare
 * them, and never persists into the trained corpus). `worker-code-check.test.ts`'s own header states the
 * reason: "a diagnostic must NEVER be the thing that takes the pool offline". A stale worker there costs
 * one wrong verdict on one invocation; a stale worker on a corpus writer costs 2,122 captures that can
 * never be told apart from current ones afterward. The stakes are not the same and the guard should not
 * pretend they are.
 *
 * ## Why this cannot import `worker-code-check.mjs` directly
 *
 * That file's `expectedWorkerCode` reaches `codeVersion`/`workerSourceDir` through a SUBPATH export
 * (`@a11ign/screenreader-worker/code-version`), which resolves through `node_modules`. This file computes `expected`
 * from the laid layer's SOURCE, which is what a worker is compared against (ADR 0012, as amended by ADR 0045 cut 9;
 * `control-has-no-dependencies.test.ts` enforces the import rule).
 * `code-drift.mjs` is the part of that file with no opinion about what "expected" means — pure comparison
 * and message-building, importing nothing but `node:child_process` — and this file computes `expected`
 * itself, the same way `fleet-playbook.ts` already does, through `layer-checkouts.ts`, which says where
 * the layer lives and reaches the `code-version.mjs` that documents itself as safe: it imports nothing but
 * node stdlib and `worker-files.mjs`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assertWorkersServe } from "@a11ign/screenreader-fleet/code-drift";
import { layerCodeVersion, layerSourceDir } from "./layer-checkouts.ts";
import { LABEL_WORDS, validLabel } from "./fleet-jobs/label.ts";
// #1356: the CONTROL PLANE's own inventory, never a checkout's `inventory.yml` -- gitignored, and this
// job is dispatched FROM the control plane (it needs `A11Y_PVE_KEY` to reach the lab at all, the same
// credential this read needs), so asking it directly costs nothing this job was not already paying.
import { readControlPlaneFleet } from "./control-plane-fleet.ts";
import { leaveOutParked } from "./fleet-parked.ts";
import type { Parked } from "./fleet-parked.ts";
import { wakeFailed, wakeFleet, wakeReportLine } from "./fleet-wake.ts";
// #3289: `--qualify-sha` says the fleet part's verdict on a sha. The sequence lives beside the poster it calls.
import { announcingDispatch, defaultRecordDir, layerRefsFromLockfile, qualificationRequest, readRecordInDir, runQualified, withLayerRefs } from "./qualification-run.ts";
import { postQualificationStatus } from "./post-qualification-status.ts";
// #2803: the SAME two-read-plus-`/health` rule `doctor` and `worker:code` use (#2790), imported rather than
// restated -- a second copy of "when is a neighbour-table address to be trusted" is the one that drifts.
import { resolvePoolAtUseTime } from "./with-control-plane-fleet.ts";
// A11-205: a box that differs from `deploy-pins.json` is out of capture, read just before the dispatch.
import { driftingBoxes } from "./fleet-drift.ts";
// #4405 (ruling, 2026-10-11): an OPEN fleet build incident stops every job that puts a box to work. The read lives beside the incident.
import { openFleetBuildIncident, type OpenIncident } from "./fleet-build-incident.ts";

// #5426: `ansible/` beside `src/`, wherever this file lives. The plane's checkout is control's own repository (`/root/control`,
// #5310), where `ansible/` is at the top; a laid copy under the core puts it at `packages/control/ansible`. Both are one
// directory up from here, so no spelling of the core's layout is needed (the `../../../` this replaced was `/` on the plane).
const ANSIBLE_DIR = fileURLToPath(new URL("../ansible/", import.meta.url));
const CATALOGUE = `${ANSIBLE_DIR}lab-job.yml`;
const ANSIBLE_CONFIG = `${ANSIBLE_DIR}ansible.cfg`;

/**
 * Every `-e key=value` extra var on the command line — the only form every example in this repo's docs
 * uses (`-e job=train`, two argv entries), and the only form `lab-job.yml`'s own header shows.
 */
export function extraVars(argv: string[]): Record<string, string> {
  const vars: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] !== "-e" && argv[i] !== "--extra-vars") continue;
    const pair = argv[i + 1];
    const eq = pair?.indexOf("=") ?? -1;
    if (eq > 0) vars[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return vars;
}

/**
 * The catalogue sliced into `{ name, block }` per job. Shared by `captureBearingJobs` and `workerDemand`:
 * both answer a question about what a job's block says, and one slicer means the two cannot disagree about
 * where a job ends. Refuses loudly when the catalogue's shape changed, because a blind scan reads as clean.
 *
 * @param {string} catalogueText the raw text of `lab-job.yml`
 */
export function catalogueJobs(catalogueText: string): { name: string; block: string; }[] {
  const from = catalogueText.indexOf("\n    lab_jobs:");
  const to = catalogueText.indexOf("\n  tasks:", from);
  if (from < 0 || to < 0) {
    throw new Error("could not find lab_jobs: ... tasks: in lab-job.yml — this file's shape changed, and "
      + "this derivation is blind rather than the catalogue being clean");
  }
  const catalogue = catalogueText.slice(from, to);
  const headers = [...catalogue.matchAll(/\n {6}([a-z][a-z0-9-]*):\n/g)];
  const jobs = headers.map((match, index) => {
    const start = match.index + 1;
    const end = index + 1 < headers.length ? headers[index + 1].index + 1 : catalogue.length;
    return { name: match[1], block: catalogue.slice(start, end) };
  });
  if (jobs.length < 15) {
    throw new Error(`only found ${jobs.length} job(s) in lab-job.yml's catalogue; the indentation this scan `
      + "depends on changed, and this derivation is blind rather than the catalogue being small");
  }
  return jobs;
}

/**
 * Every job name whose command reads `A11Y_WORKERS` from the whole fleet — DERIVED from the catalogue's
 * own text, never hand-written, for the reason `worker-files.mjs` and the signal-type scrape both taught
 * this repo: a hand-written list is a fact stated twice and this repo's record on those is that they drift.
 *
 * `lab-job.test.ts` parses this same file with a real YAML library, which `packages/control` may not
 * depend on (ADR 0012). So this slices the catalogue into per-job blocks by the indentation `lab-job.yml`
 * already commits to (job names at 6 spaces under `lab_jobs:`) rather than parsing YAML properly — a
 * narrower tool than a parser, and mutation-checked rather than trusted on the strength of reading it.
 *
 * @param {string} catalogueText the raw text of `lab-job.yml`
 */
export function captureBearingJobs(catalogueText: string): string[] {
  const jobs = catalogueJobs(catalogueText);
  return jobs
    // DERIVES ITS POOL FROM THE FLEET is the property; a VERBATIM passthrough was the string. This used to
    // require `A11Y_WORKERS={{ lab_fleet_workers }}` exactly, so the moment a job computed its pool from
    // the fleet -- `capture-only` gained a `workers` cap, sliced off the same list -- it silently dropped
    // out of the capture-bearing set and lost its fleet-staleness pre-check. Nothing would have said so:
    // the job still dispatches real captures across real boxes, and the guard that refuses a stale fleet
    // simply stops running for it.
    //
    // Widening is safe in the direction that matters: it can only ADD jobs to the protected set. A job
    // that mentions `lab_fleet_workers` in its `A11Y_WORKERS` at all is dispatching across the fleet by
    // construction, whatever it does to the list first.
    //
    // `\b` is DEFENSIVE, not load-bearing, and saying which is the point. Without it the pattern matches a
    // PREFIX, so a rename to `lab_fleet_workers_SOMETHING` would still match. The rename mutation was
    // widened at the same time to replace the fact everywhere rather than one spelling of it, and that
    // alone closes the case -- so removing `\b` now fails no test. Kept because a prefix match is wrong
    // whether or not a test happens to reach it, and recorded as unproven rather than left to read as
    // proven.
    .filter(({ block }) =>
      /setenv:\s*\[[^\]]*A11Y_WORKERS=\{\{[^}]*lab_(fleet|selected)_workers\b/.test(block))
    .map(({ name }) => name);
}

/**
 * The job named on this command line, or `undefined` if none was (a malformed invocation `lab-job.yml`'s
 * own refusal already handles, unchanged by anything here).
 */
const jobNamed = (argv: string[]): string | undefined => extraVars(argv).job;

/**
 * `-e describe=1` ends the play before anything runs — `lab-job.yml`'s own comment calls it "describing is
 * not running". Checking the fleet first would ask ten boxes over HTTP to answer a question that dispatches
 * nothing, which is not wrong, only pointless.
 */
const isDescribeOnly = (argv: string[]): boolean => extraVars(argv).describe !== undefined;

/**
 * The `ansible-playbook` argv `dispatchToAnsible` runs, pulled out so a test can read it without spawning
 * anything real.
 *
 * #1670: NO `-i` HERE, DELIBERATELY. An explicit `-i` on the command line REPLACES `ansible.cfg`'s own
 * `inventory =` setting rather than falling back to it (Ansible's documented CLI precedence), and that
 * setting is `/etc/a11ign/inventory.yml,inventory.yml` precisely so a checkout with no in-tree
 * `inventory.yml` (gitignored; a plain `git pull` deletes it, per `ansible.cfg`'s own header) still
 * resolves the fleet from the durable, installed copy. A hardcoded `-i` pointed at the in-tree path alone
 * asked for the one copy every fresh checkout and worktree does not have, and refused with "no host
 * matched" on the control plane's own persistent checkout even though `/etc/a11ign/inventory.yml` was
 * present and correct. `ANSIBLE_CONFIG` (read where this is spawned) is what makes that fallback list
 * apply at all.
 */
export function ansiblePlaybookArgs(forwarded: string[]): string[] {
  return [CATALOGUE, ...forwarded];
}

/**
 * The SAME command a human would type — `ANSIBLE_CONFIG` matters, exactly as `lab-pipeline.ts` states.
 * RETURNS the status rather than exiting (#3289): a qualified run says what the gate found AFTER the
 * dispatch, and the entry point below is what exits with it.
 */
function dispatchToAnsible(forwarded: string[]): number {
  const result = spawnSync("ansible-playbook", ansiblePlaybookArgs(forwarded),
    { cwd: ANSIBLE_DIR, stdio: "inherit", env: { ...process.env, ANSIBLE_CONFIG } });
  return result.status ?? 1;
}

export type Worker = { name: string, url: string, mac?: string, parked?: Parked };

/**
 * The fleet a job may draw on, as `{ name, url }` -- the control plane's own resolved inventory, or an
 * explicit `workers` list (whose names are the addresses, since a caller that gave addresses gave no names).
 * A refusal is a value, so `run` can exit on it and a test never touches `process.exit`.
 */
export function fleetFor(job: string, { workers, readFleet }: { workers?: string[]; readFleet: () => { workers: Worker[]; refusal: string | null; }; }): { fleet: Worker[]; refusal: null; } | { fleet: null; refusal: string; } {
  if (workers) return { fleet: workers.map((url) => ({ name: url, url })), refusal: null };
  const fleet = readFleet();
  if (fleet.refusal) {
    return { fleet: null, refusal: `REFUSING ${job}: could not learn which boxes it will dispatch to -- `
      + `${fleet.refusal}. Could not ask is not may proceed.` };
  }
  return { fleet: fleet.workers, refusal: null };
}

/**
 * #1356: THE POOL a capture-bearing job checks against, pure -- given an explicit `workers` list or the
 * control plane's own resolved fleet. `run` below is this plus the real exit.
 */
export function poolFor(job: string, input: { workers?: string[]; readFleet: () => { workers: Worker[]; refusal: string | null; }; }): { pool: string[]; refusal: null; } | { pool: null; refusal: string; } {
  const resolved = fleetFor(job, input);
  return resolved.fleet
    ? { pool: resolved.fleet.map((w) => w.url), refusal: null }
    : { pool: null, refusal: resolved.refusal };
}

/**
 * HOW A JOB NAMES ITS WORKERS, read from its catalogue block (#2655): `null` when it puts no capture on a
 * worker, else which of the three ways it can. Derived from the block's own text like `captureBearingJobs`,
 * and wider on purpose: the diagnostics that `captureBearingJobs` excludes from the STALENESS check
 * (`stability`, `gate-stability`, `capture-check`, `evidence-check`) still put captures on workers, so they
 * need those workers awake even though a stale one must not stop them.
 */
export function workerDemand(catalogueText: string, job: string): { fleet: boolean; selectable: boolean; named: boolean; } | null {
  // COMMENTS ARE NOT DEMAND. `capture-check`'s own header says it takes one worker "rather than reading
  // `lab_fleet_workers`", and scanning that sentence made a run with no `worker=` (which the playbook
  // refuses) wake the whole fleet. Only the YAML the playbook actually renders is read.
  const block = (catalogueJobs(catalogueText).find((entry) => entry.name === job)?.block ?? "")
    .split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  const demand = {
    fleet: /\blab_fleet_workers\b/.test(block),
    selectable: /\blab_selected_workers\b/.test(block),
    named: /params:\s*\{[^}]*\bworker:/.test(block),
  };
  return demand.fleet || demand.selectable || demand.named ? demand : null;
}

/**
 * The refusal of a launch whose job REQUIRES a label (A11-263: the fleet job service books a capture under a ticket key) and was given none, or one that is not a ticket key; null when the job
 * takes none or the label is good. Read from the job's own `params:` like `workerDemand`, and asked BEFORE anything is resolved or woken, so a refused launch wakes nothing. The playbook
 * refuses the same launch too (its required-parameter check and the label's shape), for the callers that do not come through here.
 */
export function labelRefusal(catalogueText: string, job: string, vars: Record<string, string>): string | null {
  const block = (catalogueJobs(catalogueText).find((entry) => entry.name === job)?.block ?? "")
    .split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  if (!/params:\s*\{[^}]*\blabel:\s*required/.test(block)) return null;
  const label = vars.label;
  if (label === undefined) return `REFUSING ${job}: it needs -e label=<ticket key>. The fleet job service books a capture under the ticket key it is for, and a launch without one is refused before any box is woken.`;
  return validLabel(label) ? null : `REFUSING ${job}: -e label=${label} is not a ticket key (${LABEL_WORDS}).`;
}

/**
 * Every catalogue job that puts a box to work, by the same `workerDemand` reading. The build-incident guard refuses this set,
 * so it is derived here and never listed by hand: a job added to the catalogue is covered the day it is written.
 */
export function fleetDispatchingJobs(catalogueText: string): string[] {
  return catalogueJobs(catalogueText).map(({ name }) => name).filter((job) => workerDemand(catalogueText, job) !== null);
}

/**
 * WHICH WORKERS THIS RUN NEEDS -- exactly those, so a job that names three wakes three and not the fleet.
 * Mirrors the playbook's own selection (`lab-job.yml`: `-e worker=<name>`, and `-e workers=<count|names>`
 * over the inventory's order) and refuses what the playbook would, BEFORE a packet is sent for a run that
 * is about to be refused anyway.
 *
 * `selected` is true when the caller NAMED the pool (`worker=` or `workers=`): a run whose population is
 * part of what it states (`#21`) may not proceed with a smaller one, which `run` reads as "all of them or
 * refuse".
 *
 *
 * @param {Record<string, string>} vars the `-e` extra vars
 */
export function neededWorkers(demand: { fleet: boolean; selectable: boolean; named: boolean; }, vars: Record<string, string>, fleet: Worker[]): { needed: Worker[]; selected: boolean; refusal: null; } | { refusal: string; } {
  const names = fleet.map((w) => w.name);
  const pick = (wanted: string[]) => {
    const missing = wanted.filter((name) => !names.includes(name));
    if (missing.length || !wanted.length) {
      return { refusal: `REFUSING: ${wanted.length ? `${missing.join(", ")} not in the inventory (${names.join(", ")})` : "that names no worker"}` };
    }
    const needed = fleet.filter((w) => wanted.includes(w.name));
    // A parked box is out of the fleet by name too: `wake.yml -l` and `fleet:wake -- <box>` are how it is tested after the physical check.
    const { skipped } = leaveOutParked(needed);
    if (skipped.length) return { refusal: `REFUSING: ${skipped.join("; ")}` };
    return { needed, selected: true, refusal: null };
  };
  // A parked box (A11-825) is out of the whole fleet and out of a count, as `lab-job.yml`'s `lab_capture_hosts` leaves it out, and refused when named.
  const { usable } = leaveOutParked(fleet);
  if (demand.named && vars.worker !== undefined) return pick([vars.worker]);
  if (demand.selectable && vars.workers !== undefined) {
    if (/^[0-9]+$/.test(vars.workers)) {
      const count = Number(vars.workers);
      return count >= 1 && count <= usable.length
        ? { needed: usable.slice(0, count), selected: true, refusal: null }
        : { refusal: `REFUSING: -e workers=${vars.workers} against a fleet of ${usable.length}` };
    }
    return pick(vars.workers.split(",").map((name) => name.trim()).filter(Boolean));
  }
  if ((demand.fleet || demand.selectable) && fleet.length && !usable.length) return { refusal: `REFUSING: every box in the fleet is parked: ${leaveOutParked(fleet).skipped.join("; ")}` };
  if (demand.fleet || demand.selectable) return { needed: usable, selected: false, refusal: null };
  // Named-only and `worker=` not given: the playbook refuses the missing required var itself.
  return { needed: [], selected: false, refusal: null };
}

/**
 * Wake exactly `needed` and wait for `ready`. The MAC arrives WITH each worker, off the one inventory read
 * `readControlPlaneFleet` already makes (#2655): a worker the inventory gives no `mac` is `no-mac` when it
 * is silent, and needs none when it is up. `wakeFleet`'s own options (`send`, `request`, `sleep`, `now`)
 * pass through `wakeOptions`.
 */
export async function wakeNeeded(needed: Worker[], { wake = wakeFleet, wakeOptions = {} }: { wake?: typeof wakeFleet; wakeOptions?: import("./fleet-wake.ts").WakeOptions; } = {}) {
  const targets = needed.map(({ name, url, mac }) => ({ name, host: new URL(url).hostname, mac: mac ?? null }));
  return wake(targets, { log: (line) => process.stdout.write(`${line}\n`), ...wakeOptions });
}

/**
 * WHAT A JOB DOES WHEN ONLY SOME OF THE WORKERS IT ASKED FOR WOKE (#2655 done-when 3), decided here:
 *
 *   - it NAMED its pool (`worker=`, `workers=`): ALL of them or REFUSE, naming each that did not come.
 *     "Which five boxes ran is part of what a scaling measurement states" (#21), and a run on four is not
 *     the run that was asked for;
 *   - it takes the WHOLE fleet: PROCEED with those that are usable, and print the rest. The dispatcher
 *     already evicts a worker that fails, and before this row a job ran with whatever answered, so one
 *     broken box (no `mac`, Wake-on-LAN off) must not stop the other fourteen. It REFUSES only when
 *     NOTHING is usable, which is `assertWorkersServe`'s own line ("none answered is not a clean fleet").
 *
 * PURE: the refusal is returned, and `run` exits on it.
 */
export function wakeRefusal(results: { name: string; host: string; state: string; detail?: string; }[], selected: boolean): string | null {
  const failed = results.filter(wakeFailed);
  if (!failed.length) return null;
  if (!selected && failed.length < results.length) return null;
  return [`REFUSING: ${failed.length} of the ${results.length} worker(s) this job needs did not come up:`,
    ...failed.map((r) => wakeReportLine(r)),
    selected ? "It named its workers, so a smaller pool is not the run that was asked for."
      : "None is usable, and a job on no worker is not a clean run."].join("\n");
}

/**
 * The extra vars `lab-job.yml` reads to build its address lists from USE-TIME addresses (#2803). Named
 * without a `lab_` prefix on purpose: they are inputs from outside the playbook, not facts it sets.
 * A caller never supplies them -- `run` refuses a command line that does -- because they are the one place
 * an address reaches the playbook other than the inventory; the playbook still proves each is a bare IPv4
 * address of an inventory worker before using it.
 */
const USE_TIME_VARS = ["resolved_addresses", "left_out_workers", "drift_excluded"];

/** @returns {string[]} `-e` arguments, none when nothing moved, nothing was left out and nothing was held out for drift */
export function useTimeArgs({ moved, leftOut, driftExcluded = [] }: { moved: Record<string, string>; leftOut: string[]; driftExcluded?: string[]; }): string[] {
  const vars: Record<string, unknown> = {};
  if (Object.keys(moved).length) vars.resolved_addresses = moved;
  if (leftOut.length) vars.left_out_workers = leftOut;
  if (driftExcluded.length) vars.drift_excluded = driftExcluded;
  return Object.keys(vars).length ? ["-e", JSON.stringify(vars)] : [];
}

/** What the read of the fleet against `deploy-pins.json` answers: the boxes that differ, or why it could not be made. */
export type DriftReading = { drifting: string[]; } | { cannotAsk: string; };

/**
 * A BOX THAT DIFFERS FROM THE MANIFEST IS OUT OF CAPTURE (A11-205, docs/adr/0001), decided on a read made just now and not on a ledger up to an hour old.
 *
 * - ONLY A CAPTURE-BEARING JOB asks: "out of capture" is about captures, and a diagnostic on a drifting box (`capture-check`, `evidence-check`) is how its fault is read.
 *   `--allow-stale-workers` does not lift it: a box that differs in Windows, Edge or NVDA is not interchangeable for capture whatever the flag says about its code.
 * - A pool the caller did NOT name loses the boxes that differ: they are named on stderr and handed to the playbook as `drift_excluded`, which removes them next to
 *   `a11y_capture: false`. The rest of the fleet keeps capturing.
 * - A pool the caller NAMED keeps its all-or-nothing rule, as `wakeRefusal` does for a box that would not wake: a run whose population is part of what it
 *   states (`#21`) may not proceed with a smaller one. Naming a box that differs is a refusal naming it.
 * - A pool in which EVERY box differs is a refusal, not an empty pool (`lab-job.yml` refuses that too, in its own words, after the dispatch).
 * - A read that cannot be made REFUSES: with no manifest every box would pass, and could not ask is not may proceed (`fleetBuildRefusal`).
 *
 * @param {Worker[]} pool the workers this run will use, after the wake
 */
export function driftDecision({ job, pool, selected, reading }: { job: string; pool: Worker[]; selected: boolean; reading: DriftReading; }):
  { refusal: string; } | { excluded: string[]; } {
  if ("cannotAsk" in reading) {
    return { refusal: `REFUSING ${job}: could not ask whether the workers match deploy-pins.json (${reading.cannotAsk}). Could not ask is not may proceed.` };
  }
  const excluded = pool.map((w) => w.name).filter((name) => reading.drifting.includes(name));
  if (excluded.length === 0) return { excluded };
  const names = excluded.join(", ");
  if (selected) {
    return { refusal: `REFUSING ${job}: ${names} differ${excluded.length === 1 ? "s" : ""} from deploy-pins.json (\`npm run fleet:status\` says how), and it named its workers, so a smaller pool is not the run that was asked for.` };
  }
  if (excluded.length === pool.length) {
    return { refusal: `REFUSING ${job}: every worker it needs differs from deploy-pins.json (${names}). A job on no worker is not a clean run.` };
  }
  return { excluded };
}

/**
 * WHERE EACH NEEDED WORKER IS NOW (#2803), before it is woken or handed to the playbook. A worker that
 * answers at its pin is used as pinned; one that does not is looked up by MAC (`resolvePoolAtUseTime`) and,
 * when found, carried on at its new address -- so the wake, the staleness check and the playbook all aim at
 * the box that is there. Reported on stderr, one line each, never written back to the inventory.
 *
 * A worker not found is NOT dropped here: it may simply be powered off, which is what the wake step is
 * for, and a box that comes up comes up at its pin. What is left out is decided AFTER the wake.
 */
async function placeAtUseTime(needed: Worker[], resolvePool: typeof resolvePoolAtUseTime): Promise<{ needed: Worker[]; moved: Record<string, string>; why: Map<string, string>; }> {
  const resolved = await resolvePool(needed);
  const moved: Record<string, string> = {};
  for (const { name, from, to } of resolved.moved) {
    moved[name] = new URL(to).hostname;
    process.stderr.write(`lab-job: MOVED ${name}: pinned ${from}, answers by MAC at ${to} -- using that address for `
      + "this run; inventory.yml is not rewritten (fix it, and ask for a DHCP reservation, #2752)\n");
  }
  return {
    needed: needed.map((w) => (moved[w.name] ? { ...w, url: withAddress(w.url, moved[w.name]) } : w)),
    moved,
    why: new Map(resolved.missing.map(({ name, why }) => [name, why])),
  };
}

/** @param {string} address the same URL, aimed at another host */
const withAddress = (url: string, address: string) => url.replace(new URL(url).hostname, address);

/**
 * Under pnpm 10, `pnpm run lab:job -- -e job=...` (the form `packages/control/CLAUDE.md` documents) runs
 * `node lab-job.ts -- -e job=...`: the `--` is KEPT. Forwarded, `ansible-playbook` reads it as the end of
 * options and takes `-e` for a playbook name, in ITS words (`the playbook: -e could not be found`), which
 * reads as a broken lab (#3919). Only a LEADING `--` is the package manager's; one later in the argv is
 * the caller's and is left alone. Dropped here, before `qualificationRequest` reads the argv, so no
 * status is posted for a run that cannot begin.
 */
export function withoutLeadingSeparator(argv: string[]): string[] {
  return argv[0] === "--" ? argv.slice(1) : argv;
}

/**
 * `lab:job`, with `--qualify-sha=<sha>` (#3289): the same run, announced as `pending` on the sha, its verdict
 * posted when it ends, and ONE re-run if the first said `failure`. Everything else is `runOnce`, unchanged.
 * The record folder is asked once, before anything is posted, and a host that names none is refused (A11-976).
 *
 * @param {Parameters<typeof runOnce>[1]} [deps] as `runOnce`
 */
export async function run(rawArgv: string[], deps: Parameters<typeof runOnce>[1] = {}): Promise<number | void> {
  const argv = withoutLeadingSeparator(rawArgv);
  const vars = extraVars(argv);
  const request = qualificationRequest(argv, {
    job: vars.job, row: vars.row, ref: vars.ref, worker: vars.worker, label: vars.label, describeOnly: isDescribeOnly(argv) });
  if (request === undefined) return runOnce(argv, deps);
  if ("refusal" in request) {
    process.stderr.write(`${request.refusal}\n`);
    return process.exit(3);
  }
  const { qualify } = deps;
  if (!qualify) throw new Error("--qualify-sha was given and run() was handed no poster: only the command-line entry passes one");
  // A11-976: asked BEFORE `pending`, because a host with no record folder can pass no run. Before the pins, which need the network.
  const recordDir = qualify.recordDir();
  if ("refusal" in recordDir) {
    process.stderr.write(`${recordDir.refusal}\n`);
    return process.exit(3);
  }
  // The layers' pins are read from `deploy-pins.json` BEFORE `pending` is posted, so a tag it pins and the layer lacks
  // refuses a run that never began and says nothing misleading on the sha (#3920).
  const pinned = withLayerRefs(request, qualify.layerRefs);
  if ("refusal" in pinned) {
    process.stderr.write(`${pinned.refusal}\n`);
    return process.exit(3);
  }
  return runQualified({
    attempt: (announce) => runOnce(pinned.argv, { ...deps, dispatch: announce(deps.dispatch ?? dispatchToAnsible) }),
    announce: (dispatch, seen) => announcingDispatch({ sha: pinned.sha, row: pinned.row, dir: recordDir.dir, dispatch }, qualify, seen),
    say: qualify.say,
  });
}

/**
 * Check the fleet, then dispatch — every dependency injectable, so a test can drive the DECISION without
 * a real fleet, a real ansible-playbook, or a real `process.exit`.
 *
 * `worker-code-check.test.ts` set the precedent for why: `assertWorkersServe` exits the process on
 * refusal, and a function built to be asserted on cannot let the test runner die with it. So `checkFleet`
 * is swapped for a fake in tests — one that returns normally to simulate a clean fleet, or throws to
 * simulate what an exit would have done — and `dispatch` is swapped for one that only records the call.
 *
 * `catalogueText`/`workers`/`expected`/`sourceDir` are left UNDEFINED by default rather than defaulted to a real read,
 * a real inventory, a real hash and a real layer checkout — those cost a file read, a fleet-wide DNS-free lookup, a
 * directory hash and (the layer lives in its own repository, so a tree without the checkout REFUSES) a host that has it, and a job like `train` or `rules-gate` that will never reach `checkFleet`
 * should not pay any of them. Resolved lazily, inside the branch that actually needs them.
 *
 *
 *
 *   `wake`, `resolvePool` and `qualify` have NO default: only the command-line entry passes the real ones
 *   (#2655, #2803, #3289, A11-205's `readDrift`), so a test that leaves one out cannot reach a socket or post a status.
 * @returns {Promise<number | void>} the dispatch's status, which the entry point exits with
 */
async function runOnce(argv: string[], {
  catalogueText, workers, expected, sourceDir,
  checkFleet = assertWorkersServe,
  dispatch = dispatchToAnsible,
  readFleet = readControlPlaneFleet,
  wake,
  resolvePool,
  readDrift,
  openIncident,
}: {
        catalogueText?: string; workers?: string[]; expected?: string; sourceDir?: string;
        checkFleet?: (expected: string, workers: string[], options: { sourceDir: string; when?: string; allow?: boolean; bareMetalUrls?: string[]; }) => Promise<void>;
        dispatch?: (forwarded: string[]) => number | void;
        readFleet?: () => { workers: Worker[]; refusal: string | null; };
        wake?: (needed: Worker[]) => Promise<{ name: string; host: string; state: string; detail?: string; }[]>;
        resolvePool?: typeof resolvePoolAtUseTime;
        readDrift?: (pool: Worker[]) => Promise<DriftReading>;
        qualify?: import("./qualification-run.ts").Poster;
        openIncident?: () => OpenIncident | null;
    } = {}): Promise<number | void> {
  // Stripped before forwarding: `ansible-playbook` does not recognise this flag and would refuse the
  // whole command line with it still attached, and it is this file's own concern, not the playbook's.
  const allowStale = argv.includes("--allow-stale-workers");
  const forwarded = argv.filter((a) => a !== "--allow-stale-workers");
  const supplied = USE_TIME_VARS.find((name) => argv.some((a) => a.includes(name)));
  if (supplied) {
    process.stderr.write(`REFUSING: ${supplied} is set by lab:job from what it resolved this run, never by a caller.\n`);
    return process.exit(3);
  }

  const job = jobNamed(argv);
  if (job && !isDescribeOnly(argv)) {
    const catalogue = catalogueText ?? readFileSync(CATALOGUE, "utf8");
    const demand = workerDemand(catalogue, job);
    // #4405: before the pool is resolved or any box is woken, so a refused job wakes nothing.
    const buildRefusal = demand ? fleetBuildRefusal(job, openIncident) : null;
    if (buildRefusal !== null) {
      process.stderr.write(`${buildRefusal}\n`);
      return process.exit(3);
    }
    // A11-263: a launch without the label its job requires is refused in the same place, before the fleet is woken (or, for a job that wakes nothing, before it is dispatched).
    const missingLabel = labelRefusal(catalogue, job, extraVars(argv));
    if (missingLabel !== null) {
      process.stderr.write(`${missingLabel}\n`);
      return process.exit(3);
    }
    if (demand) {
      // #1356: the CONTROL PLANE's own inventory when `workers` was not given directly -- never a
      // checkout's `inventory.yml`, gitignored and absent here just as it was on the control plane's own
      // persistent checkout (#1670). Refused in ITS OWN words before anything is asked of a worker,
      // rather than handing an empty pool to a check that reads it as "no workers were given".
      const needs = neededFor(job, demand, argv, { workers, readFleet });
      if (needs.refusal !== null) {
        process.stderr.write(`${needs.refusal}\n`);
        return process.exit(3);
      }
      const usable = await placeWakeAndCheck({ needs, catalogue, job }, { expected, sourceDir, checkFleet, allowStale, wake, resolvePool, readDrift });
      return dispatch([...forwarded, ...useTimeArgs(usable)]);
    }
  }

  return dispatch(forwarded);
}

/** Resolve, wake, then check staleness -- in that order, each for a reason the comments below give. */
async function placeWakeAndCheck({ needs, catalogue, job }: { needs: { needed: Worker[]; selected: boolean; }; catalogue: string; job: string; }, { expected, sourceDir, checkFleet, allowStale, wake, resolvePool, readDrift }: {
        expected?: string; sourceDir?: string; checkFleet: (expected: string, workers: string[], options: { sourceDir: string; when?: string; allow?: boolean; bareMetalUrls?: string[]; }) => Promise<void>;
        allowStale: boolean; wake?: (needed: Worker[]) => Promise<{ name: string; host: string; state: string; detail?: string; }[]>;
        resolvePool?: typeof resolvePoolAtUseTime;
        readDrift?: (pool: Worker[]) => Promise<DriftReading>;
    }): Promise<{ moved: Record<string, string>; leftOut: string[]; driftExcluded: string[]; }> {
  // RESOLVE FIRST (#2803): the wake and the staleness check below both aim at an address, and a worker that
  // moved answers nothing at its pin -- which the wake would wait five minutes on and then call missing.
  const placed = resolvePool && needs.needed.length
    ? await placeAtUseTime(needs.needed, resolvePool)
    : { needed: needs.needed, moved: {}, why: new Map() };
  // WAKE NEXT (#2655): the staleness check below reads `/health`, and a worker that is powered off
  // between jobs answers nothing, which `describeCodeDrift` refuses as "none answered".
  const leftOut = wake && placed.needed.length ? await wakeOrRefuse({ ...needs, needed: placed.needed }, wake, placed.why) : [];
  const awake = placed.needed.filter((w) => !leftOut.includes(w.name));
  // DRIFT NEXT (A11-205): after the wake, because a box that was asleep can only be read now, and before the staleness check, which would refuse a box whose worker
  // code differs from the manifest's instead of leaving it out. A box that differs is out of capture; `readDrift` is passed only by the command-line entry.
  const capturing = captureBearingJobs(catalogue).includes(job);
  const driftExcluded = readDrift && capturing && awake.length ? await excludeDrifting({ job, pool: awake, selected: needs.selected, readDrift }) : [];
  const pool = awake.filter((w) => !driftExcluded.includes(w.name)).map((w) => w.url);
  if (capturing) {
    const hash = expected ?? await layerCodeVersion("nvda-worker");
    await checkFleet(hash, pool, {
      when: "before dispatching to the lab", allow: allowStale, bareMetalUrls: pool,
      sourceDir: sourceDir ?? layerSourceDir("nvda-worker"),
    });
    // A real checkFleet exits the process on refusal; reaching here means it passed (or --allow-stale-workers).
  }
  return { moved: placed.moved, leftOut, driftExcluded };
}

/** The boxes of `pool` that differ from the manifest right now, each said on stderr, or the process exits 3 with the refusal. */
async function excludeDrifting({ job, pool, selected, readDrift }: { job: string; pool: Worker[]; selected: boolean; readDrift: (pool: Worker[]) => Promise<DriftReading>; }): Promise<string[]> {
  const decision = driftDecision({ job, pool, selected, reading: await readDrift(pool) });
  if ("refusal" in decision) {
    process.stderr.write(`${decision.refusal}\n`);
    return process.exit(3);
  }
  for (const name of decision.excluded) {
    process.stderr.write(`lab-job: DRIFT ${name} (${pool.find((w) => w.name === name)?.url}): differs from deploy-pins.json -- out of capture, left out of this run\n`);
  }
  return decision.excluded;
}

/**
 * The fleet build incident (a11ign#4405, chairman's ruling): OPEN means the fleet is stopped, and a read that cannot be made
 * refuses too. "Could not ask" is not "may proceed". Returns the refusal, or `null` when the job may go on.
 */
export function fleetBuildRefusal(job: string, openIncident?: () => OpenIncident | null): string | null {
  let incident: OpenIncident | null;
  try {
    if (!openIncident) throw new Error("lab:job was handed no reader for it");
    incident = openIncident();
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return `REFUSING ${job}: could not ask whether a fleet build incident is open (${reason}). Could not ask is not may proceed.`;
  }
  if (incident === null) return null;
  const laggards = incident.laggards.map(({ box, build }) => `${box} on ${build}`).join(", ") || "none named";
  return `REFUSING ${job}: a fleet build incident (a11ign#${incident.number}) is open -- ${laggards}. `
    + `No lab job or corpus run until every box is on ${incident.target ?? "the newest build"}; fleet:patch --apply brings them there.`;
}

/** The fleet, then the part of it this run needs -- each refusal in its own words. */
function neededFor(job: string, demand: { fleet: boolean; selectable: boolean; named: boolean; }, argv: string[], sources: { workers?: string[]; readFleet: () => { workers: Worker[]; refusal: string | null; }; }): { needed: Worker[]; selected: boolean; refusal: null; } | { refusal: string; } {
  const resolved = fleetFor(job, sources);
  return resolved.fleet ? neededWorkers(demand, extraVars(argv), resolved.fleet) : { refusal: resolved.refusal };
}

/**
 * Wake `needed`, and return the NAMES of the workers a job that took the whole fleet goes on without
 * (#2803): each is printed as MISSING with the reason the resolution gave, and the playbook leaves it out
 * of the pool it builds. A job that named its pool refuses instead (`wakeRefusal`), unchanged.
 *
 *
 *
 * @param {Map<string, string>} why the resolution's reason per worker it could not find
 */
async function wakeOrRefuse({ needed, selected }: { needed: Worker[]; selected: boolean; }, wake: (needed: Worker[]) => Promise<{ name: string; host: string; state: string; detail?: string; }[]>, why: Map<string, string>): Promise<string[]> {
  const results = await wake(needed);
  process.stdout.write(`${results.map((r) => wakeReportLine(r)).join("\n")}\n`);
  const refusal = wakeRefusal(results, selected);
  if (refusal) {
    process.stderr.write(`${refusal}\n`);
    process.exit(3);
  }
  const gone = results.filter(wakeFailed);
  for (const { name } of gone) {
    const url = needed.find((w) => w.name === name)?.url;
    process.stderr.write(`lab-job: MISSING ${name} (${url}): ${why.get(name) ?? "did not come up"} -- left out of this run\n`);
  }
  return gone.map((r) => r.name);
}

// `wake` is passed HERE and defaults to nothing in `run`, so a test that drives `run` with fakes cannot
// reach a real socket by leaving a dependency out. `lab-job.test.ts`-style tests read this line (#2655).
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const qualify = {
    post: postQualificationStatus,
    layerRefs: layerRefsFromLockfile,
    recordDir: defaultRecordDir,
    readRecord: readRecordInDir,
  };
  process.exit(await run(process.argv.slice(2), { wake: wakeNeeded, resolvePool: resolvePoolAtUseTime, readDrift: driftingBoxes, qualify, openIncident: openFleetBuildIncident }) ?? 0);
}
