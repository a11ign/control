/**
 * Does `lab:job` refuse a CAPTURE-BEARING job before dispatching to the lab at all?
 *
 * The fault being closed: `npm run lab:job -- -e job=capture-acceptance` used to be a bare
 * `ansible-playbook` call. It dispatches over the lab's own SSH key, the lab starts the job, and the
 * job's own script runs `assertFleetRunsThisCheckout` — THIRTY SECONDS LATER, telling you to run
 * `fleet:deploy`. Correct and one round trip too late.
 *
 * These tests deliberately never call `run()` in a way that reaches a real fleet, a real
 * `ansible-playbook`, or a real `process.exit` — the same discipline `worker-code-check.test.ts` states
 * for the identical reason: a function built to be asserted on cannot let the test runner die with it.
 * `checkFleet` and `dispatch` are swapped for fakes throughout.
 */
// no-token: gh -- the #3289 tests hand the poster a RECORDING `gh` and the rest drive pure argv/text; run with `gh` off PATH and no token env, the 15 `#3289` tests pass and the `(rendered)` ones skip with no `ansible-playbook`
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

import { neededWorkers, ansiblePlaybookArgs, captureBearingJobs, catalogueJobs, driftDecision, extraVars, fleetBuildRefusal, fleetDispatchingJobs, run, poolFor, useTimeArgs, withoutLeadingSeparator } from "./lab-job.ts";
import type { DriftReading } from "./lab-job.ts";
import type { OpenIncident } from "./fleet-build-incident.ts";
import { resolvePoolAtUseTime } from "./with-control-plane-fleet.ts";
import { postQualificationStatus } from "./post-qualification-status.ts";
import { outcomeOf, qualificationRequest, readRecordFrom, withLayerRefs } from "./qualification-run.ts";

/** Where the layer's source would be on a host that holds the checkout; a tree without one has none, and these tests swap the check that reads it. */
const LAYER_SRC = "/layer-checkout/packages/nvda-worker/src/";
// The reader every fleet-dispatching test hands `run()`: no incident open. Without one a test would reach GitHub, or refuse for want of a reader.
const NO_OPEN_INCIDENT = () => null;

const CATALOGUE = readFileSync(fileURLToPath(new URL("../ansible/lab-job.yml", import.meta.url)), "utf8");

test("-e job=<name> is read regardless of what else is on the line", () => {
  assert.deepEqual(extraVars(["-e", "job=train"]), { job: "train" });
  assert.deepEqual(extraVars(["-e", "job=capture-only", "-e", "only=route-title-stale+"]),
    { job: "capture-only", only: "route-title-stale+" });
  assert.deepEqual(extraVars(["--extra-vars", "job=stability", "-e", "worker=a11y-worker-2"]),
    { job: "stability", worker: "a11y-worker-2" });
});

test("no -e job= at all reads as no job — the same malformed invocation lab-job.yml already refuses", () => {
  assert.deepEqual(extraVars([]), {});
  assert.deepEqual(extraVars(["-e"]), {});
  assert.deepEqual(extraVars(["--allow-stale-workers"]), {});
});

test("the capture-bearing jobs are exactly these, against the real catalogue", () => {
  // Pinned by MEMBERSHIP, not just count — the same reasoning `asserting-subtypes.test.ts` gives: two
  // numbers can stay right while the wrong job moves into or out of the set, and this is the strongest
  // claim this file makes (which job gets a fleet check before it can waste a lab dispatch).
  assert.deepEqual([...captureBearingJobs(CATALOGUE)].sort(), [
    "capture", "capture-acceptance", "capture-acceptance-2", "capture-only", "capture-real-pages",
    "everything", "retrain",
  ].sort(),
  "the set of jobs that dispatch real captures across the fleet changed. Each one runs "
    + "capture-real-pages.mjs or capture-screenreader-dataset.mjs, directly or through its own chain "
    + "(retrain -> training:capture, everything -> retrain) -- update this list with the reason, not just "
    + "the membership.");
});

test("stability, gate-stability and evidence-check are NOT capture-bearing — they are diagnostics", () => {
  // The asymmetry `worker-code-check.test.ts` already states: "a diagnostic must NEVER be the thing that
  // takes the pool offline." A stale worker under one of these costs a wrong verdict on one invocation; a
  // stale worker under a corpus writer costs 2,122 captures indistinguishable from current ones for ever.
  // Refusing these too would make every developer typing `-e job=stability` need a healthy ten-box fleet
  // for a gate that only ever touches ONE named worker -- exactly the over-broad guard that gets routed
  // around until the override is the habit.
  const jobs = captureBearingJobs(CATALOGUE);
  for (const name of ["stability", "gate-stability", "evidence-check", "gate-probe-order"]) {
    assert.ok(!jobs.includes(name), `${name} must not be classified as capture-bearing`);
  }
});

test("an ordinary job the fleet never touches is unaffected", () => {
  const jobs = captureBearingJobs(CATALOGUE);
  for (const name of ["train", "sweep", "rules-gate", "rules-coverage", "promote", "check-signals"]) {
    assert.ok(!jobs.includes(name), `${name} does not touch a worker and must not be gated`);
  }
});

test("the discovery is real, so this cannot pass having examined nothing", () => {
  assert.ok(captureBearingJobs(CATALOGUE).length >= 5,
    "found too few capture-bearing jobs; the indentation scan is broken, not the catalogue empty");
});

test("a renamed setenv key or a re-indented catalogue is refused, not silently read as empty", () => {
  // MUTATION CHECK on the ARTEFACT this derivation depends on, not the doc: rename the fact it looks for,
  // and confirm the scan notices rather than quietly returning zero.
  // RENAME THE FACT, not one spelling of it. This replaced the verbatim `A11Y_WORKERS={{ lab_fleet_workers
  // }}` only, so a job computing its pool FROM the fleet -- `capture-only` slicing it for a `workers` cap --
  // survived the rename and the mutation reported the derivation broken when it was the mutation that was
  // narrow. The derivation keys on the fact appearing inside an `A11Y_WORKERS=` template; so must this.
  const renamed = CATALOGUE.replace(/lab_(fleet|selected)_workers/g, "pool");
  assert.deepEqual(captureBearingJobs(renamed), [],
    "renaming the fact every entry keys on must drop every job, or this scan is reading something else");

  const reindented = CATALOGUE.replace(/\n {6}capture:\n/, "\n        capture:\n");
  assert.ok(!captureBearingJobs(reindented).includes("capture"),
    "re-indenting one job's header must drop it from the set rather than silently keep matching");
});

test("the catalogue boundary markers are load-bearing, and their absence is refused loudly", () => {
  assert.throws(() => captureBearingJobs("no catalogue markers here at all"),
    /could not find lab_jobs/, "an unrecognisable file must throw, not return an empty or partial list");
});

test("a capture-bearing job checks the fleet BEFORE dispatching, with the pool it will actually use", () => {
  const seen: { checked?: unknown[]; dispatched?: unknown[] } = {};
  const order: string[] = [];
  return run(["-e", "job=capture-only", "-e", "label=A11-263", "-e", "only=route-title-stale+"], {
    catalogueText: CATALOGUE,
    workers: ["http://203.0.113.107:8765", "http://203.0.113.59:8765"],
    expected: "deadbeefdeadbeef", sourceDir: LAYER_SRC, openIncident: NO_OPEN_INCIDENT,
    checkFleet: async (expected, workers, options) => {
      order.push("checked");
      seen.checked = [expected, workers, options];
    },
    dispatch: (forwarded) => {
      order.push("dispatched");
      seen.dispatched = forwarded;
    },
  }).then(() => {
    assert.deepEqual(order, ["checked", "dispatched"], "the fleet must be checked before anything dispatches");
    assert.equal(seen.checked?.[0], "deadbeefdeadbeef");
    assert.deepEqual(seen.checked?.[1], ["http://203.0.113.107:8765", "http://203.0.113.59:8765"]);
    assert.equal((seen.checked?.[2] as { when?: string })?.when, "before dispatching to the lab");
    assert.deepEqual(seen.dispatched, ["-e", "job=capture-only", "-e", "label=A11-263", "-e", "only=route-title-stale+"]);
  });
});

test("#1356: with no `workers` given, poolFor resolves the pool from the CONTROL PLANE's own inventory, "
  + "never a checkout's inventory.yml", () => {
  const resolved = poolFor("capture-only", {
    readFleet: () => ({ refusal: null, workers: [{ name: "a11y-worker-2", url: "http://192.0.2.2:8765" }] }),
  });
  assert.deepEqual(resolved, { pool: ["http://192.0.2.2:8765"], refusal: null });
});

test("#1356: an explicit `workers` list wins, and the control plane is never asked", () => {
  let called = false;
  const resolved = poolFor("capture-only", {
    workers: ["http://203.0.113.107:8765"],
    readFleet: () => { called = true; return { refusal: null, workers: [] }; },
  });
  assert.deepEqual(resolved, { pool: ["http://203.0.113.107:8765"], refusal: null });
  assert.equal(called, false);
});

test("#1356: a control plane that could not be asked REFUSES in its own words, naming the job -- pure, "
  + "so `run` can exit on it without this test ever touching process.exit", () => {
  const resolved = poolFor("capture-only", {
    readFleet: () => ({ refusal: "no inventory exists at /etc/a11ign/inventory.yml on the control plane", workers: [] }),
  });
  assert.equal(resolved.pool, null);
  assert.match(String(resolved.refusal), /^REFUSING capture-only: could not learn which boxes it will dispatch to -- /);
  assert.match(String(resolved.refusal), /no inventory exists at \/etc\/a11ign\/inventory\.yml/);
});

test("#1356: with no `workers` given, a capture-bearing job's pool comes from the CONTROL PLANE's own "
  + "inventory, never a checkout's inventory.yml -- through run() itself", () => {
  const seen: { checked?: unknown[] } = {};
  return run(["-e", "job=capture-only", "-e", "label=A11-263", "-e", "only=route-title-stale+"], {
    catalogueText: CATALOGUE, expected: "deadbeefdeadbeef", sourceDir: LAYER_SRC, openIncident: NO_OPEN_INCIDENT,
    readFleet: () => ({ refusal: null, workers: [{ name: "a11y-worker-2", url: "http://192.0.2.2:8765" }] }),
    checkFleet: async (expected, workers, options) => { seen.checked = [expected, workers, options]; },
    dispatch: () => {},
  }).then(() => {
    assert.deepEqual(seen.checked?.[1], ["http://192.0.2.2:8765"]);
    assert.deepEqual((seen.checked?.[2] as { bareMetalUrls?: unknown })?.bareMetalUrls, ["http://192.0.2.2:8765"]);
  });
});

test("a refusing check stops the job from ever reaching dispatch", () => {
  // Simulates what `assertWorkersServe` does for real: it exits the process on refusal, which never
  // returns. A fake that THROWS is the safe proxy for "does not return normally" — real `process.exit`
  // cannot be exercised here without risking the test runner, the same reason worker-code-check.test.ts
  // never calls the exiting function directly.
  let dispatched = false;
  return run(["-e", "job=capture", "-e", "label=A11-263"], {
    catalogueText: CATALOGUE,
    workers: ["http://203.0.113.107:8765"],
    expected: "deadbeefdeadbeef", sourceDir: LAYER_SRC, openIncident: NO_OPEN_INCIDENT,
    checkFleet: async () => { throw new Error("FLEET IS NOT RUNNING THIS CHECKOUT"); },
    dispatch: () => { dispatched = true; },
  }).then(
    () => assert.fail("run() must propagate a refusing check rather than continuing to dispatch"),
    (error: Error) => {
      assert.match(error.message, /FLEET IS NOT RUNNING THIS CHECKOUT/);
      assert.equal(dispatched, false, "dispatch must never run after the check refuses");
    },
  );
});

test("a non-capture-bearing job never checks the fleet at all, and dispatches unaffected", () => {
  let checked = false;
  let dispatched: string[] | undefined;
  return run(["-e", "job=train", "-e", "out=varied"], {
    catalogueText: CATALOGUE,
    workers: [],
    expected: "irrelevant", sourceDir: LAYER_SRC,
    checkFleet: async () => { checked = true; },
    dispatch: (forwarded) => { dispatched = forwarded; },
  }).then(() => {
    assert.equal(checked, false, "train touches no worker and must never trigger a fleet check");
    assert.deepEqual(dispatched, ["-e", "job=train", "-e", "out=varied"]);
  });
});

test("-e describe=1 skips the fleet check too — nothing is about to run", () => {
  let checked = false;
  return run(["-e", "job=capture", "-e", "label=A11-263", "-e", "describe=1"], {
    catalogueText: CATALOGUE,
    workers: ["http://203.0.113.107:8765"],
    expected: "deadbeefdeadbeef", sourceDir: LAYER_SRC, openIncident: NO_OPEN_INCIDENT,
    checkFleet: async () => { checked = true; },
    dispatch: () => {},
  }).then(() => {
    assert.equal(checked, false,
      "-e describe=1 ends the play before anything runs, so checking ten boxes over HTTP first answers "
      + "nothing the operator asked for");
  });
});

test("--allow-stale-workers reaches the check as `allow: true` and is stripped before dispatch", () => {
  let allow: unknown;
  let dispatched: string[] | undefined;
  return run(["-e", "job=capture", "-e", "label=A11-263", "--allow-stale-workers"], {
    catalogueText: CATALOGUE,
    workers: ["http://203.0.113.107:8765"],
    expected: "deadbeefdeadbeef", sourceDir: LAYER_SRC, openIncident: NO_OPEN_INCIDENT,
    checkFleet: async (_expected, _workers, options: { allow?: boolean }) => { allow = options.allow; },
    dispatch: (forwarded) => { dispatched = forwarded; },
  }).then(() => {
    assert.equal(allow, true);
    // `ansible-playbook` does not recognise this flag and would refuse the whole command line with it
    // still attached, so it must never reach the forwarded argv.
    assert.deepEqual(dispatched, ["-e", "job=capture", "-e", "label=A11-263"]);
  });
});

test("a non-capture job never reads the real inventory or hashes the worker source", () => {
  // `workers`/`expected` are left undefined in `run`'s defaults deliberately -- resolving either costs a
  // real `inventory.yml` read or a real directory hash, and `train` should not pay for either. Calling
  // this with NEITHER `workers` NOR `expected` supplied proves it: if `run` fell back to computing them
  // eagerly, this would hit the real filesystem/hash unconditionally rather than skip it.
  let checked = false;
  let dispatched: string[] | undefined;
  return run(["-e", "job=train", "-e", "out=varied"], {
    catalogueText: CATALOGUE,
    checkFleet: async () => { checked = true; },
    dispatch: (forwarded) => { dispatched = forwarded; },
  }).then(() => {
    assert.equal(checked, false);
    assert.deepEqual(dispatched, ["-e", "job=train", "-e", "out=varied"]);
  });
});

test("no -e job= at all runs straight to dispatch — the same as no job was ever passed", () => {
  let checked = false;
  let dispatched: string[] | undefined;
  return run([], {
    catalogueText: CATALOGUE,
    workers: [],
    expected: "irrelevant", sourceDir: LAYER_SRC,
    checkFleet: async () => { checked = true; },
    dispatch: (forwarded) => { dispatched = forwarded; },
  }).then(() => {
    assert.equal(checked, false);
    assert.deepEqual(dispatched, []);
  });
});

test("#1670: the ansible-playbook argv never hardcodes -i, so ansible.cfg's own inventory fallback "
  + "(/etc/a11ign/inventory.yml,inventory.yml) applies", () => {
  // MEASURED 2026-09-17 on the control plane's own persistent checkout: no in-tree
  // packages/control/ansible/inventory.yml (a plain `git pull` deletes it, gitignored) and
  // /etc/a11ign/inventory.yml present and correct. An explicit -i on the command line REPLACES
  // ansible.cfg's `inventory =` setting rather than falling back to it (Ansible's own documented CLI
  // precedence), so a hardcoded `-i packages/control/ansible/inventory.yml` asked for the one copy that
  // checkout did not have and refused "no host matched" even though the durable copy was right there.
  const args = ansiblePlaybookArgs(["-e", "job=train"]);
  assert.ok(!args.includes("-i"),
    "an explicit -i replaces ansible.cfg's inventory fallback list rather than falling back to it -- "
    + "this argv must never carry one");
  assert.deepEqual(args.slice(1), ["-e", "job=train"],
    "every forwarded arg must still reach ansible-playbook, in order");
  // #5426: the playbook is named by where THIS checkout keeps it, and it exists there (the positive control: a path
  // naming the core's laid layout is absent in control's own checkout, where `ansible/` is at the top).
  assert.equal(args[0], fileURLToPath(new URL("../ansible/lab-job.yml", import.meta.url)));
  assert.ok(existsSync(args[0]), `${args[0]} must exist in this checkout`);
});

// ---------------------------------------------------------------------------------------------------------
// #2304: `-e exclude=` leaves a NAMED GROUP of heads out of a train, and is the ONLY way to.
//
// The lever exists so #2258's isolating retrain can be dispatched without editing `rule-ownership.json`
// (who decides a subtype, for every run) or running the trainer over ssh by hand (the hole ADR 0013 closed).
// What these pin is what makes it SAFE to have: a fixed list, no expressible subtype or path, no landing
// in the candidate directory, and a train that names no `exclude` running exactly the argv it always did.
// Text pins run everywhere; the RENDERED ones need ansible-core and skip honestly without it.
// ---------------------------------------------------------------------------------------------------------

/** The text between two anchors of the catalogue, the anchors excluded. Throws rather than return "". */
function between(text: string, from: string, to: string): string {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `could not slice lab-job.yml between ${JSON.stringify(from)} and `
    + `${JSON.stringify(to)}; the catalogue was reshaped and this reads nothing`);
  return text.slice(start + from.length, end);
}

const TRAIN_ENTRY = between(CATALOGUE, "\n      train:\n", "\n      build-realism:\n");
const TRAIN_ARGV = between(TRAIN_ENTRY, "        argv: ", "        timeout:");
const TRAIN_APPEND = TRAIN_ENTRY.match(/argvAppend: "\{\{[\s\S]*?\}\}"/)?.[0] ?? "";
const EXCLUSIONS_BLOCK = "    lab_exclude_flag:" + between(CATALOGUE, "\n    lab_exclude_flag:",
  "\n    # THE SHAPE OF AN `-e only=` VALUE");
const EXCLUDE_ASSERTS = "    - name: A train that leaves a head out names the group" + between(CATALOGUE,
  "\n    - name: A train that leaves a head out names the group",
  "\n    # Same containment, same reason: a NAME from a fixed list, never a path. This one becomes an env var");
const JOB_ARGV_LINE = CATALOGUE.match(/^ {8}job_argv: (".*")$/m)?.[1] ?? "";

/** `name: ['a', 'b']` lines of the exclusion map, as `{ name: [a, b] }`. */
function exclusionGroups(): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const [, name, list] of EXCLUSIONS_BLOCK.matchAll(/^ {6}([a-z][a-z0-9-]*): \[(.*)\]\s*$/gm)) {
    groups[name] = [...list.matchAll(/'([^']+)'/g)].map(([, subtype]) => subtype);
  }
  return groups;
}

test("#2304: the exclusion groups are exactly these, and the flag is the trainer's own", () => {
  // MEMBERSHIP, not a count: two lists can stay the same length while the wrong head moves in.
  assert.deepEqual(exclusionGroups(), { "status-heads": ["4.1.3:status-progress", "4.1.3:status-waiting"] },
    "the groups `-e exclude=` may name changed. Add a group with the reason (which retrain needs it), and "
    + "update this list -- a group is a standing permission to train a model without a head.");
  assert.match(EXCLUSIONS_BLOCK, /^ {4}lab_exclude_flag: '--exclude-subtype='$/m,
    "the flag the job appends is not the one train-screenreader-model.py declares");
});

test("#2304: `exclude` reaches the command ONLY as a key into the fixed map — no subtype or path is expressible", () => {
  // Every read of `exclude` in the train entry, minus the two sanctioned spellings, must leave none. A
  // third spelling (`lab_exclude_flag ~ exclude`) would put the caller's string on the trainer's argv.
  assert.ok(TRAIN_APPEND.includes("lab_train_exclusions[exclude]"),
    "the train job no longer looks `exclude` up in the fixed map");
  const rest = TRAIN_APPEND.replace("lab_train_exclusions[exclude]", "").replace("exclude is defined", "");
  assert.ok(!/\bexclude\b/.test(rest),
    `\`exclude\` is read some other way than as a key of \`lab_train_exclusions\`, so a caller's own string `
    + `could reach the trainer: ${rest}`);
  assert.ok(!/\bexclude\b/.test(TRAIN_ARGV), "`argv` reads `exclude` directly; it may only reach `argvAppend`");
  assert.match(TRAIN_ENTRY, /params: \{out: optional, exclude: optional\}/);
});

test("#2304: the include appends `argvAppend` and nothing else, so run-job.yml still takes one list", () => {
  assert.equal(JOB_ARGV_LINE, '"{{ lab_jobs[job].argv + (lab_jobs[job].argvAppend | default([])) }}"',
    "the include no longer builds job_argv as argv + an OPTIONAL argvAppend");
  assert.equal(CATALOGUE.match(/argvAppend:/g)?.length, 1, "only `train` may carry an argvAppend today");
});

test("#2304: the two refusals are guarded on train + exclude, and say what they check", () => {
  assert.equal(EXCLUDE_ASSERTS.match(/when: job == 'train' and exclude is defined/g)?.length, 2,
    "both refusals must fire for a train that names an exclude, and only for that");
  assert.match(EXCLUDE_ASSERTS, /that: exclude in lab_train_exclusions/, "an unlisted name must be refused");
  assert.match(EXCLUDE_ASSERTS, /- out is defined\s+- out != 'candidate'/,
    "an exclusion must name a scratch directory, and never the candidate's");
});

// ---- the same claims, RENDERED by ansible itself --------------------------------------------------------

const HAS_ANSIBLE = spawnSync("ansible-playbook", ["--version"]).status === 0;
const NO_ANSIBLE = "ansible-playbook is not on PATH -- an honest skip, not a pass. The text pins above still ran.";

/** Dedent `block` by `by` spaces so it can be re-nested at another depth. */
const dedent = (block: string, by: number) => block.split("\n")
  .map((line) => line.startsWith(" ".repeat(by)) ? line.slice(by) : line).join("\n");

type TrainRun = { status: number | null; output: string; base: string[] | null; argv: string[] | null };

/**
 * Runs the REAL train entry, exclusion map, refusal tasks and `job_argv` expression -- all lifted from
 * lab-job.yml byte for byte, so nothing here re-implements them -- under ansible-playbook with `-e job=train`
 * and the given extras. `base` is `argv` alone; `argv` is what the include would hand to run-job.yml.
 */
function runTrain(extras: string[]): TrainRun {
  const dir = mkdtempSync(join(tmpdir(), "lab-train-exclude-"));
  try {
    const out = (name: string) => join(dir, `${name}.json`);
    writeFileSync(join(dir, "vars.yml"), [
      "lab_python: /opt/py",
      dedent(EXCLUSIONS_BLOCK, 4).trimEnd(),
      "lab_jobs:", "  train:", dedent(TRAIN_ENTRY, 4).trimEnd(), "",
    ].join("\n"));
    writeFileSync(join(dir, "play.yml"), [
      "- hosts: localhost", "  gather_facts: false", "  vars:", `    job_argv: ${JOB_ARGV_LINE}`, "  tasks:",
      EXCLUDE_ASSERTS.trimEnd(),
      ...["base", "argv"].flatMap((name) => [
        `    - name: Render ${name}`, "      ansible.builtin.copy:",
        `        content: "{{ ${name === "base" ? "lab_jobs[job].argv" : "job_argv"} | to_json }}"`,
        `        dest: ${out(name)}`]), "",
    ].join("\n"));
    const run = spawnSync("ansible-playbook", ["play.yml", "-e", "@vars.yml", "-e", "job=train", ...extras],
      { cwd: dir, encoding: "utf8", env: { ...process.env, ANSIBLE_LOCALHOST_WARNING: "False" } });
    const read = (name: string): string[] | null => {
      try { return JSON.parse(readFileSync(out(name), "utf8")); } catch { return null; }
    };
    return { status: run.status, output: `${run.stdout}${run.stderr}`, base: read("base"), argv: read("argv") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#2304 (rendered): a train with no `exclude` hands run-job.yml exactly `argv`, unchanged",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    for (const extras of [[], ["-e", "out=varied"]]) {
      const run = runTrain(extras);
      assert.equal(run.status, 0, run.output);
      assert.ok(run.base && run.base.length >= 5, "the base argv did not render, so equality below is vacuous");
      assert.deepEqual(run.argv, run.base, `${extras.join(" ") || "no extras"}: argvAppend changed a train that named no exclude`);
      assert.ok(!run.argv?.some((arg) => arg.startsWith("--exclude")), "an exclusion flag appeared unasked");
    }
  });

test("#2304 (rendered): `exclude=status-heads` appends one flag per subtype after argv, and nothing else",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const run = runTrain(["-e", "exclude=status-heads", "-e", "out=scratch"]);
    assert.equal(run.status, 0, run.output);
    assert.ok(run.base && run.argv);
    assert.deepEqual(run.argv, [...run.base,
      "--exclude-subtype=4.1.3:status-progress", "--exclude-subtype=4.1.3:status-waiting"]);
    assert.match(run.base[run.base.indexOf("--output") + 1], /model-scratch$/, "`out` no longer names the directory");
  });

test("#2304 (rendered): an unlisted name, a subtype, a path, no `out`, and `out=candidate` are each REFUSED",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const refused: Array<[string[], RegExp]> = [
      [["-e", "exclude=nope", "-e", "out=scratch"], /must be one of: status-heads/],
      [["-e", "exclude=4.1.3:status-progress", "-e", "out=scratch"], /must be one of: status-heads/],
      [["-e", "exclude=../../etc", "-e", "out=scratch"], /must be one of: status-heads/],
      [["-e", "exclude=status-heads"], /needs an explicit -e out=/],
      [["-e", "exclude=status-heads", "-e", "out=candidate"], /needs an explicit -e out=/],
    ];
    for (const [extras, message] of refused) {
      const run = runTrain(extras);
      assert.notEqual(run.status, 0, `${extras.join(" ")} was accepted`);
      assert.match(run.output, message, `${extras.join(" ")} was refused for the wrong reason`);
      assert.equal(run.argv, null, `${extras.join(" ")} rendered an argv after being refused`);
    }
  });

// ---------------------------------------------------------------------------------------------------------
// #2334: `explain-case` -- what did the model see on ONE held-out acceptance case?
//
// It is read-only and takes two parameters from the wire, `case` and `out`, and the containment is the point:
// `case` reaches the command only as `--case=<value>` and only after `lab_case_id_shape` has matched it, and
// `out` is a NAME from the list `acceptance` already uses. So neither a path nor a flag is expressible.
// Text pins run everywhere; the RENDERED ones need ansible-core and skip honestly without it.
// ---------------------------------------------------------------------------------------------------------

const EXPLAIN_CASE_ENTRY = between(CATALOGUE, "\n      explain-case:\n", "\n      rules-coverage:\n");
const CASE_ASSERT = "    - name: An explain-case job names case ids and nothing else" + between(CATALOGUE,
  "\n    - name: An explain-case job names case ids and nothing else",
  "\n    - name: An explain-case criterion is a dotted WCAG number");
const CRITERION_ASSERT = "    - name: An explain-case criterion is a dotted WCAG number" + between(CATALOGUE,
  "\n    - name: An explain-case criterion is a dotted WCAG number",
  "\n    - name: A train job names its scratch output from a fixed list");
const OUT_ASSERT = "    - name: A train job names its scratch output from a fixed list" + between(CATALOGUE,
  "\n    - name: A train job names its scratch output from a fixed list",
  "\n    - name: A train that leaves a head out names the group from a fixed list");
const CASE_SHAPE_LINE = CATALOGUE.match(/^ {4}lab_case_id_shape: (.*)$/m)?.[1] ?? "";
const CRITERION_SHAPE_LINE = CATALOGUE.match(/^ {4}lab_criterion_shape: (.*)$/m)?.[1] ?? "";

const jobsOf = () => (parseYaml(CATALOGUE) as Array<{ vars?: { lab_jobs?: Record<string, { argv: string[]; params?: unknown }> } }>)
  .flatMap((play) => (play.vars?.lab_jobs ? [play.vars.lab_jobs] : []))[0];

test("#2334/#2386: `explain-case` takes `case` (required), `out` and `criterion` (optional), and runs `scorer:explain --case=`", () => {
  const job = jobsOf()["explain-case"];
  assert.ok(job, "the catalogue has no `explain-case` job, so #2258 cannot read a held-out case's features");
  assert.deepEqual(job.params, { case: "required", out: "optional", criterion: "optional" });
  // A templated LIST, because the flag is appended or absent (`prune-orphan-captures`' form); what it renders is
  // pinned below, against the list this entry was before `criterion` existed.
  assert.equal(typeof job.argv, "string");
  assert.match(job.argv as unknown as string, /\['\/usr\/bin\/corepack', 'pnpm', 'run', '--silent', 'scorer:explain', '--',\s+'--model=' ~ \(out \| default\('candidate'\)\), '--case=' ~ case\]/);
  assert.match(job.argv as unknown as string, /\+ \(\['--criterion=' ~ criterion\] if criterion is defined else \[\]\)/);
});

test("#2334: `case` reaches the argv ONLY as the value of `--case=`, and is asserted against the shared shape", () => {
  // A second spelling of `case` on the argv (`{{ case }}` bare, or joined into a path) would put the caller's
  // string somewhere the shape was not written to contain.
  const argvTemplate = EXPLAIN_CASE_ENTRY.slice(EXPLAIN_CASE_ENTRY.indexOf("argv:"));
  assert.equal(argvTemplate.match(/~ case\b/g)?.length, 1, "`case` is interpolated more than once");
  assert.match(argvTemplate, /'--case=' ~ case\]/);
  assert.match(CASE_ASSERT, /when: job == 'explain-case'/);
  assert.match(CASE_ASSERT, /case is match\(lab_case_id_shape\)/,
    "`case` is not contained by the shape `capture-only` uses");
  assert.match(OUT_ASSERT, /job in \[[^\]]*'explain-case'[^\]]*\]/, "`out` for explain-case is not from the fixed list");
});

test("#2334: no existing job's argv changed -- the neighbours that share its asserts render what they always did", () => {
  const jobs = jobsOf();
  assert.deepEqual(jobs["explain-feature"].argv, ["/usr/bin/corepack", "pnpm", "run", "--silent", "scorer:explain-feature",
    "--subtype", "{{ subtype }}", "--feature", "{{ feature }}"]);
  // The three that read `out` beside it, through the assert whose `when` list gained a member.
  assert.ok(jobs.acceptance.argv.at(-1)?.endsWith("model-{{ out | default('candidate') }}/acceptance-report.json"));
  assert.equal(jobs.acceptance.argv[0], "{{ lab_python }}");
  assert.deepEqual(jobs["capture-only"].params, { only: "required", workers: "optional", capture_root: "optional", label: "required" });
  // The one the row added is the only one that reaches the case reader; nothing else grew a `--case=`.
  const withCase = Object.entries(jobs).filter(([, job]) => JSON.stringify(job.argv).includes("--case="));
  assert.deepEqual(withCase.map(([name]) => name), ["explain-case"]);
  // #2386: likewise the only job that reaches `--criterion=`, and only through the shape-asserted parameter.
  const withCriterion = Object.entries(jobs).filter(([, job]) => JSON.stringify(job.argv).includes("--criterion="));
  assert.deepEqual(withCriterion.map(([name]) => name), ["explain-case"]);
});

test("#2386: `criterion` is asserted against the dotted-WCAG shape, and only when it was supplied", () => {
  assert.equal(CRITERION_SHAPE_LINE, "'^[1-4][.][0-9]{1,2}[.][0-9]{1,2}$'");
  assert.match(CRITERION_ASSERT, /when: job == 'explain-case' and criterion is defined/);
  assert.match(CRITERION_ASSERT, /criterion is match\(lab_criterion_shape\)/);
  assert.match(CRITERION_ASSERT, /lab_criterion_shape/, "the refusal does not name the shape");
});

/** Renders the REAL entry and the REAL two asserts under ansible-playbook, the shape `runTrain` uses. */
function runExplainCase(extras: string[]): { status: number | null; output: string; argv: string[] | null } {
  const dir = mkdtempSync(join(tmpdir(), "lab-explain-case-"));
  try {
    const dest = join(dir, "argv.json");
    writeFileSync(join(dir, "vars.yml"), [
      `lab_case_id_shape: ${CASE_SHAPE_LINE}`, `lab_criterion_shape: ${CRITERION_SHAPE_LINE}`,
      "lab_jobs:", "  explain-case:", dedent(EXPLAIN_CASE_ENTRY, 4).trimEnd(), "",
    ].join("\n"));
    writeFileSync(join(dir, "play.yml"), [
      "- hosts: localhost", "  gather_facts: false", "  tasks:", CASE_ASSERT.trimEnd(), CRITERION_ASSERT.trimEnd(), OUT_ASSERT.trimEnd(),
      "    - name: Render argv", "      ansible.builtin.copy:",
      "        content: \"{{ lab_jobs[job].argv | to_json }}\"", `        dest: ${dest}`, "",
    ].join("\n"));
    const run = spawnSync("ansible-playbook", ["play.yml", "-e", "@vars.yml", "-e", "job=explain-case", ...extras],
      { cwd: dir, encoding: "utf8", env: { ...process.env, ANSIBLE_LOCALHOST_WARNING: "False" } });
    let argv: string[] | null = null;
    try { argv = JSON.parse(readFileSync(dest, "utf8")); } catch { argv = null; }
    return { status: run.status, output: `${run.stdout}${run.stderr}`, argv };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#2334 (rendered): a well-formed case id, or a comma-separated list, renders `--model=` and `--case=` and nothing else",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const one = runExplainCase(["-e", "case=acceptance-b3-status-taxi"]);
    assert.equal(one.status, 0, one.output);
    assert.deepEqual(one.argv?.slice(-2), ["--model=candidate", "--case=acceptance-b3-status-taxi"]);
    const many = runExplainCase(["-e", "case=a-one,b.two,c+", "-e", "out=scratch"]);
    assert.equal(many.status, 0, many.output);
    assert.deepEqual(many.argv?.slice(-2), ["--model=scratch", "--case=a-one,b.two,c+"]);
  });

test("#2386 (rendered): with `criterion` unset the argv is byte-identical to what it was before the parameter existed",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const before = ["/usr/bin/corepack", "pnpm", "run", "--silent", "scorer:explain", "--", "--model=candidate",
      "--case=acceptance-b3-sections-tree"];
    const run = runExplainCase(["-e", "case=acceptance-b3-sections-tree"]);
    assert.equal(run.status, 0, run.output);
    assert.equal(JSON.stringify(run.argv), JSON.stringify(before));
    const named = runExplainCase(["-e", "case=acceptance-b3-sections-tree", "-e", "out=scratch"]);
    assert.equal(JSON.stringify(named.argv), JSON.stringify([...before.slice(0, 6), "--model=scratch", before[7]]));
  });

test("#2386 (rendered): `criterion` set appends `--criterion=<X>` after `--case=`, and nothing else moves",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const run = runExplainCase(["-e", "case=acceptance-b3-sections-tree", "-e", "criterion=4.1.3"]);
    assert.equal(run.status, 0, run.output);
    assert.deepEqual(run.argv, ["/usr/bin/corepack", "pnpm", "run", "--silent", "scorer:explain", "--", "--model=candidate",
      "--case=acceptance-b3-sections-tree", "--criterion=4.1.3"]);
  });

test("#2386 (rendered): a `criterion` that is not a dotted WCAG number is REFUSED, naming the shape",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    // JSON extra vars for the same reason as the case refusals: `criterion=a b` would be split on the space.
    const refused = ["../../etc", "--model=x", "4.1", "4.1.3.1", "5.1.1", "0.1.1", "4.1.a", "4.1.3 ", " 4.1.3",
      "4.1.3\n--x", "", "4.100.3", "$(id)", "4.1.3;id"];
    for (const value of refused) {
      const run = runExplainCase(["-e", "case=ok-case", "-e", JSON.stringify({ criterion: value })]);
      assert.notEqual(run.status, 0, `criterion ${JSON.stringify(value)} was accepted`);
      assert.match(run.output, /must be a dotted WCAG number/, `${JSON.stringify(value)} was refused for the wrong reason`);
      assert.equal(run.argv, null, `${JSON.stringify(value)} rendered an argv after being refused`);
    }
  });

test("#2334 (rendered): a malformed case, a path, a flag, no case, and an unlisted `out` are each REFUSED",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    // JSON extra vars, not `case=<value>`: ansible splits a key=value string on whitespace, so `case=a b` would
    // reach the shape as `a` with a stray word beside it and the space would never be tested at all.
    const withCase = (value: string) => ["-e", JSON.stringify({ case: value })];
    const shape = /explain-case needs -e case=/;
    const refused: Array<[string[], RegExp]> = [
      ...["../../etc/passwd", "/runs/model-candidate", "--model=x", "a b", "a;rm -rf /", "Upper", "a,,b",
        "acceptance-b3-status-taxi/bad", "", "$(id)"].map((value): [string[], RegExp] => [withCase(value), shape]),
      [[], shape],
      [[...withCase("ok-case"), "-e", "out=../../etc"], /must be one of: candidate, multidefect, varied, scratch/],
    ];
    for (const [extras, message] of refused) {
      const run = runExplainCase(extras);
      assert.notEqual(run.status, 0, `${extras.join(" ") || "(no case)"} was accepted`);
      assert.match(run.output, message, `${extras.join(" ")} was refused for the wrong reason`);
      assert.equal(run.argv, null, `${extras.join(" ")} rendered an argv after being refused`);
    }
  });

test("#2580: `promote-accepting-regression` is `promote`'s argv plus `--accept-regression`, with the same params and timeout", () => {
  const jobs = jobsOf() as Record<string, { argv: string[]; params?: unknown; timeout?: number }>;
  const promote = jobs.promote;
  const accepting = jobs["promote-accepting-regression"];
  assert.ok(accepting, "the catalogue has no `promote-accepting-regression` job, so the ruled v20 promotion (#2536) cannot run");
  assert.deepEqual(accepting.argv, [...promote.argv, "--accept-regression"]);
  assert.deepEqual(accepting.params, promote.params);
  assert.equal(accepting.timeout, promote.timeout);
});

test("#2580 (positive control): the flag is reachable by exactly ONE named job, never as an option of another", () => {
  // A run that only showed the new job present would be satisfied by a flag added to `promote` as well, which
  // is the whole reason the job is separate: which regression you accept must be readable off the job list.
  const jobs = jobsOf() as Record<string, { argv: string[]; params?: Record<string, string> }>;
  assert.ok(!jobs.promote.argv.includes("--accept-regression"), "`promote` carries the flag itself");
  const carriers = Object.entries(jobs)
    .filter(([, job]) => JSON.stringify(job).includes("accept-regression")).map(([name]) => name);
  assert.deepEqual(carriers, ["promote-accepting-regression"]);
  // Nor may a caller parameter carry it: every job shares `lab_caller_params`, so a name there is a flag
  // every job's guard would have to reason about. Read from the catalogue's own list, so a new name is seen.
  const play = (parseYaml(CATALOGUE) as Array<{ vars?: { lab_caller_params?: string[] } }>)
    .find((entry) => entry.vars?.lab_caller_params);
  const callerParams = play?.vars?.lab_caller_params ?? [];
  assert.ok(callerParams.length > 0, "found no `lab_caller_params`, so the check below examined nothing");
  assert.deepEqual(callerParams.filter((name) => /accept|regress/i.test(name)), []);
});

test("#2580: the job's header comment says why it is separate and names the ruling it carries", () => {
  // Joined across the comment's own line breaks, so a re-wrap of the prose does not read as a deletion.
  const header = between(CATALOGUE, "\n      # THE SAME PROMOTION, ACCEPTING", "\n      promote-accepting-regression:\n")
    .replace(/\n\s*#\s?/g, " ");
  assert.match(header, /#2536/);
  assert.match(header, /SEPARATE job/);
  assert.match(header, /which regression you are asserting you have read and accepted/);
});

// ---------------------------------------------------------------------------------------------------------
// #2764: `a11y_capture: false` keeps a host out of `A11Y_WORKERS` on the ANSIBLE path too.
//
// #2660 taught `fleet-env.mjs` the declaration and left this path building `lab_fleet_workers` from
// `groups['a11y_workers']` unfiltered, so every `capture-real-pages` run was handed the host the declaration
// exists to keep out. The two readers of one inventory must agree; the meaning of the key is written once, in
// `inventory.example.yml`, and not repeated here.
//
// The tasks are LIFTED from lab-job.yml byte for byte and run under ansible-playbook against a real inventory.
// ---------------------------------------------------------------------------------------------------------

const CAPTURE_MARK = "    - name: Only a literal true or false may be declared as a11y_capture";
const CAPTURE_TASKS = `${CAPTURE_MARK}\n` + between(CATALOGUE, `\n${CAPTURE_MARK}\n`, "\n    # `-e workers=N` MUST NAME A POOL");
const SELECTION_MARK = "    - name: Which workers this run may use";
const SELECTION_TASKS = `${SELECTION_MARK}\n`
  + between(CATALOGUE, `\n${SELECTION_MARK}\n`, "\n    - name: Address the selected workers\n");

type PoolRun = { status: number | null; output: string; fleet: string | null; selected: string[] | null };

/** `hosts` maps a worker name to the lines of vars under it, e.g. `["a11y_capture: false"]`. */
function runPool(hosts: Record<string, string[]>, extras: string[] = []): PoolRun {
  const dir = mkdtempSync(join(tmpdir(), "lab-capture-pool-"));
  try {
    const FIRST_HOST_OCTET = 10;
    const addressOf = (i: number) => `192.0.2.${FIRST_HOST_OCTET + i}`;
    writeFileSync(join(dir, "inventory.yml"), [
      "all:", "  children:", "    a11y_workers:", "      hosts:",
      ...Object.entries(hosts).flatMap(([name, vars], i) => [
        `        ${name}:`, `          ansible_host: ${addressOf(i)}`, ...vars.map((line) => `          ${line}`)]),
      "",
    ].join("\n"));
    writeFileSync(join(dir, "play.yml"), [
      "- hosts: localhost", "  gather_facts: false", "  tasks:",
      CAPTURE_TASKS.trimEnd(), SELECTION_TASKS.trimEnd(),
      "    - name: Render", "      ansible.builtin.copy:",
      "        content: \"{{ {'fleet': lab_fleet_workers, 'selected': lab_selected_hosts} | to_json }}\"",
      `        dest: ${join(dir, "out.json")}`, "",
    ].join("\n"));
    const run = spawnSync("ansible-playbook", ["-i", "inventory.yml", "play.yml", ...extras],
      { cwd: dir, encoding: "utf8", env: { ...process.env, ANSIBLE_LOCALHOST_WARNING: "False" } });
    let rendered: { fleet: string; selected: string[] } | null = null;
    try { rendered = JSON.parse(readFileSync(join(dir, "out.json"), "utf8")); } catch { rendered = null; }
    return { status: run.status, output: `${run.stdout}${run.stderr}`,
      fleet: rendered?.fleet ?? null, selected: rendered?.selected ?? null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#2764 (rendered): a host declaring `a11y_capture: false` is absent from the fleet list; undeclared and `true` are present",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const run = runPool({
      "a11y-worker-a": [],
      "a11y-worker-b": ["a11y_capture: false"],
      "a11y-worker-c": ["a11y_capture: true"],
    });
    assert.equal(run.status, 0, run.output);
    assert.equal(run.fleet, "http://192.0.2.10:8765,http://192.0.2.12:8765",
      "the excluded host must be absent, the undeclared and the `true` host present, in inventory order");
    assert.deepEqual(run.selected, ["a11y-worker-a", "a11y-worker-c"]);
  });

test("#2764 (rendered): a fleet declaring nothing is unchanged, so this is not a filter that always drops something",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const run = runPool({ "a11y-worker-a": [], "a11y-worker-b": [] });
    assert.equal(run.status, 0, run.output);
    assert.equal(run.fleet, "http://192.0.2.10:8765,http://192.0.2.11:8765");
  });

test("#2764 (rendered): `-e workers=<n>` counts from the capturing hosts, never from an excluded one",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const hosts = { "a11y-worker-a": ["a11y_capture: false"], "a11y-worker-b": [], "a11y-worker-c": [] };
    const one = runPool(hosts, ["-e", "workers=1"]);
    assert.equal(one.status, 0, one.output);
    assert.deepEqual(one.selected, ["a11y-worker-b"], "the first host in the inventory is excluded, so it cannot be 'the first one'");
    const tooMany = runPool(hosts, ["-e", "workers=3"]);
    assert.notEqual(tooMany.status, 0, "3 boxes were granted from a fleet that has 2 to capture on");
    assert.match(tooMany.output, /more boxes than the fleet has to capture on/);
  });

test("#2764 (rendered): a pool with no capturing host, and a non-boolean declaration, are each REFUSED",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const none = runPool({ "a11y-worker-a": ["a11y_capture: false"] });
    assert.notEqual(none.status, 0, "an empty capture pool was accepted");
    assert.match(none.output, /no capture pool/);
    assert.equal(none.fleet, null);
    const spelled = runPool({ "a11y-worker-a": ['a11y_capture: "false"'], "a11y-worker-b": [] });
    assert.notEqual(spelled.status, 0, "a quoted \"false\" was read as not declared");
    assert.match(spelled.output, /other than `true` or `false`/);
  });

test("#2764: every job that pools the fleet reads `lab_fleet_workers`, which is built from the capture hosts",
  () => {
    assert.match(CAPTURE_TASKS, /lab_fleet_workers: >-\s+\{\{ lab_capture_hosts\b/,
      "lab_fleet_workers is no longer derived from lab_capture_hosts");
    assert.ok(!/lab_fleet_workers: >-\s+\{\{ groups\[/.test(CATALOGUE),
      "lab_fleet_workers is built from the unfiltered group again");
  });


// ---------------------------------------------------------------------------------------------------------
// #2803: `lab:job` builds its pool from addresses resolved AT USE TIME, not the inventory pin.
//
// THE FIXTURE: three workers. `a` answers at its pin. `b` is silent at its pin and its MAC reads at another
// address, twice, where `/health` answers (a MOVED worker). `c` is silent everywhere and reads nowhere (MISSING).
// The resolution is `resolvePoolAtUseTime` ITSELF, given a fake probe and a fake neighbour read, so the
// two-read-plus-`/health` rule is the shipped one and not a restatement of it.
// ---------------------------------------------------------------------------------------------------------

const PIN = (i: number) => `http://192.0.2.${i}:8765`;
const MOVED_TO = "192.0.2.99";
const FLEET_2803 = [
  { name: "a11y-worker-a", url: PIN(10), mac: "aa:bb:cc:dd:ee:01" },
  { name: "a11y-worker-b", url: PIN(11), mac: "aa:bb:cc:dd:ee:02" },
  { name: "a11y-worker-c", url: PIN(12), mac: "aa:bb:cc:dd:ee:03" },
];
const UP_AT = new Set([PIN(10), `http://${MOVED_TO}:8765`]);
const fixtureResolver = (workers: typeof FLEET_2803, macReads: Array<Map<string, string>> = []) => {
  const reads = [...macReads];
  return () => resolvePoolAtUseTime(workers, {
    probe: async (url) => UP_AT.has(url),
    macRead: () => reads.shift() ?? new Map(),
  });
};
const sameMove = () => [new Map([["a11y-worker-b", MOVED_TO]]), new Map([["a11y-worker-b", MOVED_TO]])];

type Drive2803 = { events: string[]; woken: { name: string; url: string }[]; checkedPool: string[]; driftAsked?: string[];
  dispatched: string[] | null; exited: number | undefined; stderr: string };

async function drive2803(argv: string[], { workers = FLEET_2803, macReads = sameMove(), openIncident = NO_OPEN_INCIDENT, readDrift }: { workers?: typeof FLEET_2803; macReads?: Array<Map<string, string>>; openIncident?: () => OpenIncident | null; readDrift?: (pool: { name: string; url: string; }[]) => Promise<DriftReading> } = {}): Promise<Drive2803> {
  const seen: Drive2803 = { events: [], woken: [], checkedPool: [], dispatched: null, exited: undefined, stderr: "" };
  // `openIncident` is what #4405 reads: passed here, so an incident-open test drives the same path a real launch does.
  const realExit = process.exit;
  const realOut = process.stdout.write.bind(process.stdout);
  const realErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => { seen.stderr += chunk; return true; }) as typeof process.stderr.write;
  process.exit = ((code: number) => { seen.exited = code; throw new Error(`exit ${code}`); }) as typeof process.exit;
  try {
    await run(argv, {
      catalogueText: CATALOGUE, expected: "deadbeefdeadbeef", sourceDir: LAYER_SRC, openIncident,
      readFleet: () => ({ refusal: null, workers }),
      resolvePool: (needed) => fixtureResolver(needed as typeof FLEET_2803, macReads)(),
      // A worker is up exactly where the fixture says something answers; `c` never is, so waking it fails.
      wake: async (needed) => {
        seen.events.push("wake");
        seen.woken = needed.map(({ name, url }) => ({ name, url }));
        return needed.map((w) => ({ name: w.name, host: w.name, state: UP_AT.has(w.url) ? "already-up" : "no-answer" }));
      },
      ...(readDrift ? { readDrift: async (pool: { name: string; url: string; }[]) => { seen.events.push("drift"); seen.driftAsked = pool.map((w) => w.name); return readDrift(pool); } } : {}),
      checkFleet: async (_expected, pool) => { seen.events.push("check"); seen.checkedPool = pool as string[]; },
      dispatch: (forwarded) => { seen.events.push("dispatch"); seen.dispatched = forwarded; },
    });
  } catch (error) {
    if (!/^exit \d$/.test((error as Error).message)) throw error;
  } finally {
    process.exit = realExit;
    process.stdout.write = realOut;
    process.stderr.write = realErr;
  }
  return seen;
}

// ---------------------------------------------------------------------------------------------------------
// #4405 (chairman's ruling): an OPEN fleet build incident stops every job that dispatches to the fleet, and a
// read that cannot be made refuses too. The set is DERIVED from the catalogue, never listed here, so a fleet
// job written tomorrow is covered the day it lands.
// ---------------------------------------------------------------------------------------------------------

const OPEN_INCIDENT: OpenIncident = {
  number: 4405, createdAt: "2026-10-01T00:00:00Z", target: "build-42",
  laggards: [{ box: "a11y-worker-b", build: "build-41" }],
};
const INCIDENT_OPEN = () => OPEN_INCIDENT;
const INCIDENT_UNREADABLE = (): OpenIncident | null => { throw new Error("gh could not be reached"); };

test("#4405: the positive control -- the derived set is non-empty and holds every capture-bearing job, so the refusal loop below cannot pass by finding nothing", () => {
  const dispatching = fleetDispatchingJobs(CATALOGUE);
  assert.ok(dispatching.length > 0, "an empty set would make every refusal test below pass vacuously");
  for (const job of captureBearingJobs(CATALOGUE)) {
    assert.ok(dispatching.includes(job), `${job} is capture-bearing, so it must count as fleet-dispatching`);
  }
});

test("A11-263: a launch of a job that requires a label, with none or a bad one, exits 3 naming the parameter before any box is woken, checked or dispatched", async () => {
  const labelled = catalogueJobs(CATALOGUE).filter(({ block }) => /params:\s*\{[^}]*\blabel:\s*required/.test(block)).map(({ name }) => name);
  assert.ok(labelled.length === 12, `the twelve jobs that book the fleet job service: ${labelled}`);
  for (const job of labelled) {
    const extra = ["stability", "gate-stability", "capture-check"].includes(job) ? ["-e", "worker=a11y-worker-a"] : job === "capture-only" ? ["-e", "only=x"] : [];
    for (const [label, why] of [[[], /needs -e label=<ticket key>/], [["-e", "label=a b"], /-e label=a b is not a ticket key/], [["-e", "label=$(id)"], /is not a ticket key/]] as const) {
      const seen = await drive2803(["-e", `job=${job}`, ...extra, ...label]);
      assert.equal(seen.exited, 3, `${job} ${label.join(" ")} must exit 3`);
      assert.deepEqual(seen.events, [], `${job} must not wake, check or dispatch`);
      assert.equal(seen.dispatched, null, `${job} must not dispatch`);
      assert.match(seen.stderr, new RegExp(`^REFUSING ${job}: `));
      assert.match(seen.stderr, why);
    }
  }
  // POSITIVE CONTROL: a job that takes no label is not asked for one, and the same launch WITH a good label is dispatched.
  const train = await drive2803(["-e", "job=train"]);
  assert.notEqual(train.exited, 3, "train books nothing and needs no label");
  const capture = await drive2803(["-e", "job=capture", "-e", "label=A11-263"]);
  assert.notEqual(capture.exited, 3);
  assert.ok(capture.dispatched !== null, "a labelled capture is dispatched");
});

test("#4405: every catalogue job that dispatches to the fleet is refused while the incident is open -- before any box wakes, is checked or is dispatched", async () => {
  for (const job of fleetDispatchingJobs(CATALOGUE)) {
    const seen = await drive2803(["-e", `job=${job}`], { openIncident: INCIDENT_OPEN });
    const prefix = `REFUSING ${job}: a fleet build incident (a11ign#4405) is open`;
    assert.equal(seen.exited, 3, `${job} must exit 3`);
    assert.deepEqual(seen.events, [], `${job} must not wake, check or dispatch`);
    assert.equal(seen.dispatched, null, `${job} must not dispatch`);
    assert.equal(seen.stderr.slice(0, prefix.length), prefix, `${job} must say why, in the file's own shape`);
  }
});

test("#4405: the refusal names the incident, the box still behind, and the build it waits for", () => {
  assert.equal(fleetBuildRefusal("capture", INCIDENT_OPEN),
    "REFUSING capture: a fleet build incident (a11ign#4405) is open -- a11y-worker-b on build-41. "
    + "No lab job or corpus run until every box is on build-42; fleet:patch --apply brings them there.");
});

test("#4405: an incident with no laggards named still refuses, and an unknown target says so rather than naming none", () => {
  const message = fleetBuildRefusal("capture", () => ({ ...OPEN_INCIDENT, target: null, laggards: [] }));
  assert.match(String(message), /is open -- none named\. No lab job or corpus run until every box is on the newest build;/);
});

test("#4405: no open incident is no refusal", () => {
  assert.equal(fleetBuildRefusal("capture", () => null), null);
});

test("#4405: a read that cannot be made REFUSES in its own words -- could not ask is not may proceed", () => {
  assert.equal(fleetBuildRefusal("capture", INCIDENT_UNREADABLE),
    "REFUSING capture: could not ask whether a fleet build incident is open (gh could not be reached). Could not ask is not may proceed.");
});

test("#4405: a caller that hands over no reader refuses, rather than reading the absence of a reader as no incident", () => {
  assert.equal(fleetBuildRefusal("capture"),
    "REFUSING capture: could not ask whether a fleet build incident is open (lab:job was handed no reader for it). Could not ask is not may proceed.");
});

test("#4405: an unreadable incident refuses through run() before anything wakes, is checked or is dispatched", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263"], { openIncident: INCIDENT_UNREADABLE });
  assert.equal(seen.exited, 3);
  assert.deepEqual(seen.events, []);
  assert.equal(seen.dispatched, null);
  assert.match(seen.stderr, /could not ask whether a fleet build incident is open \(gh could not be reached\)\. Could not ask is not may proceed\./);
});

test("#4405: -e describe=1 and a job with no fleet demand are not refused while the incident is open", async () => {
  const described = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "describe=1"], { openIncident: INCIDENT_OPEN });
  assert.equal(described.exited, undefined, "describe=1 runs nothing, so there is nothing to refuse");
  assert.doesNotMatch(described.stderr, /REFUSING/);
  assert.deepEqual(described.dispatched, ["-e", "job=capture", "-e", "label=A11-263", "-e", "describe=1"]);

  assert.ok(!fleetDispatchingJobs(CATALOGUE).includes("train"), "train must have no fleet demand for this to mean anything");
  const train = await drive2803(["-e", "job=train", "-e", "out=varied"], { openIncident: INCIDENT_OPEN });
  assert.equal(train.exited, undefined);
  assert.doesNotMatch(train.stderr, /REFUSING/);
  assert.deepEqual(train.dispatched, ["-e", "job=train", "-e", "out=varied"]);
});

const passed = (dispatched: string[] | null) =>
  JSON.parse(String(dispatched?.at(-1) ?? "{}")) as Record<string, unknown>;

test("#2803: a whole-fleet job wakes, checks and is dispatched at the MOVED worker's resolved address, not its pin", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"]);
  assert.equal(seen.exited, undefined);
  assert.deepEqual(seen.woken.find((w) => w.name === "a11y-worker-b")?.url, `http://${MOVED_TO}:8765`,
    "the wake must aim at where the box is, or it waits five minutes on an address nothing answers at");
  assert.ok(!seen.checkedPool.includes(PIN(11)), "the staleness check must not be aimed at the moved worker's pin");
  assert.deepEqual(seen.checkedPool, [PIN(10), `http://${MOVED_TO}:8765`]);
  assert.deepEqual(passed(seen.dispatched), {
    resolved_addresses: { "a11y-worker-b": MOVED_TO }, left_out_workers: ["a11y-worker-c"] });
  assert.deepEqual(seen.dispatched?.slice(0, 6), ["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"], "the caller's own arguments are untouched");
});

test("#2803: each moved worker is named with its old AND new address, and each missing worker with why", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"]);
  assert.match(seen.stderr, new RegExp(`MOVED a11y-worker-b: pinned ${PIN(11)}, answers by MAC at http://${MOVED_TO}:8765`));
  assert.match(seen.stderr, new RegExp(`MISSING a11y-worker-c \\(${PIN(12)}\\): no answer at its pin, and its mac is not on the network segment -- left out`));
  assert.doesNotMatch(seen.stderr, /MOVED a11y-worker-[ac]\b/, "a worker that answers at its pin is not reported as moved");
});

test("#2803: a worker that is missing does not block a job whose pool the caller did not name", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"]);
  assert.deepEqual(seen.events, ["wake", "check", "dispatch"]);
  assert.equal(seen.exited, undefined);
});

test("#2803: a NAMED pool keeps its all-or-nothing rule -- naming the missing worker is a refusal, never a smaller pool", async () => {
  const seen = await drive2803(["-e", "job=capture-only", "-e", "label=A11-263", "-e", "workers=a11y-worker-a,a11y-worker-c", "-e", "only=x"]);
  assert.equal(seen.exited, 3);
  assert.deepEqual(seen.events, ["wake"], "neither the check nor the dispatch may run after the refusal");
  assert.equal(seen.dispatched, null);
});

test("#2803: a NAMED pool whose members are all found -- one of them moved -- runs, and its moved address goes to the playbook", async () => {
  const seen = await drive2803(["-e", "job=capture-only", "-e", "label=A11-263", "-e", "workers=a11y-worker-a,a11y-worker-b", "-e", "only=x"]);
  assert.equal(seen.exited, undefined);
  assert.deepEqual(passed(seen.dispatched), { resolved_addresses: { "a11y-worker-b": MOVED_TO } },
    "nothing is left out of a pool that named its members");
});

test("#2803: a healthy fleet pays one probe each, and its dispatch line is byte-identical to before this row", async () => {
  const healthy = FLEET_2803.slice(0, 1);
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"], { workers: healthy, macReads: [] });
  assert.deepEqual(seen.dispatched, ["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"]);
  assert.equal(seen.stderr, "", "nothing moved and nothing missing, so nothing is said");
});

test("#2803: two neighbour reads that DISAGREE trust no address -- the worker is missing, not moved to whichever read came first", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"],
    { macReads: [new Map([["a11y-worker-b", MOVED_TO]]), new Map([["a11y-worker-b", "192.0.2.77"]])] });
  assert.doesNotMatch(String(seen.dispatched?.join(" ")), /resolved_addresses/);
  assert.match(seen.stderr, /MISSING a11y-worker-b[^\n]*read as 192\.0\.2\.99 once and not again/);
});

test("#2803: a caller may not supply the use-time variables -- they are what lab:job resolved, and nothing else", async () => {
  for (const attempt of ["resolved_addresses={\"a11y-worker-a\":\"192.0.2.1\"}", "left_out_workers=[]"]) {
    const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", attempt]);
    assert.equal(seen.exited, 3, attempt);
    assert.equal(seen.dispatched, null, attempt);
  }
});

test("#2803: useTimeArgs renders nothing for an undisturbed fleet, and JSON for the two things that changed", () => {
  assert.deepEqual(useTimeArgs({ moved: {}, leftOut: [] }), []);
  assert.deepEqual(JSON.parse(useTimeArgs({ moved: { w: "192.0.2.5" }, leftOut: [] })[1]), { resolved_addresses: { w: "192.0.2.5" } });
  assert.deepEqual(JSON.parse(useTimeArgs({ moved: {}, leftOut: ["w"] })[1]), { left_out_workers: ["w"] });
});

// ---------------------------------------------------------------------------------------------------------
// A11-205: a box that differs from `deploy-pins.json` is OUT OF CAPTURE, on a read made just before the dispatch
// (the pool is built on the control plane, so a ledger up to an hour old would be the wrong thing to trust).
// ---------------------------------------------------------------------------------------------------------

const DRIFTING_A: DriftReading = { drifting: ["a11y-worker-a"] };
const NOTHING_DRIFTS: DriftReading = { drifting: [] };

test("A11-205: a whole-fleet job leaves a drifting box out of the pool it checks and dispatches, and says so", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"], { readDrift: async () => DRIFTING_A });
  assert.equal(seen.exited, undefined);
  assert.deepEqual(seen.checkedPool, [`http://${MOVED_TO}:8765`], "the box that differs is not in the staleness check's pool, which would refuse its worker code instead of leaving it out");
  assert.deepEqual(passed(seen.dispatched), {
    resolved_addresses: { "a11y-worker-b": MOVED_TO }, left_out_workers: ["a11y-worker-c"], drift_excluded: ["a11y-worker-a"] });
  assert.match(seen.stderr, new RegExp(`DRIFT a11y-worker-a \\(${PIN(10)}\\): differs from deploy-pins\\.json -- out of capture, left out of this run`));
  assert.deepEqual(seen.driftAsked, ["a11y-worker-a", "a11y-worker-b"], "it asks about the boxes that are up, at the addresses they answer on now");
});

test("A11-205: the drift read comes AFTER the wake (a sleeping box can only be read once it is up) and BEFORE the staleness check", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"], { readDrift: async () => NOTHING_DRIFTS });
  assert.deepEqual(seen.events, ["wake", "drift", "check", "dispatch"]);
});

test("A11-205 NEGATIVE CONTROL: a fleet on the manifest dispatches byte-for-byte as before, and a caller that passes no reader is unchanged", async () => {
  const healthy = FLEET_2803.slice(0, 1);
  const clean = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"], { workers: healthy, macReads: [], readDrift: async () => NOTHING_DRIFTS });
  assert.deepEqual(clean.dispatched, ["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"]);
  assert.equal(clean.stderr, "");
  const unread = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"]);
  assert.doesNotMatch(String(unread.dispatched?.join(" ")), /drift_excluded/);
  assert.deepEqual(unread.events, ["wake", "check", "dispatch"]);
});

test("A11-205: a NAMED pool keeps its all-or-nothing rule: naming a drifting box is a refusal naming it, never a smaller pool", async () => {
  const seen = await drive2803(["-e", "job=capture-only", "-e", "label=A11-263", "-e", "workers=a11y-worker-a,a11y-worker-b", "-e", "only=x"], { readDrift: async () => DRIFTING_A });
  assert.equal(seen.exited, 3);
  assert.deepEqual(seen.events, ["wake", "drift"], "neither the check nor the dispatch may run after the refusal");
  assert.equal(seen.dispatched, null);
  assert.match(seen.stderr, /REFUSING capture-only: a11y-worker-a differs from deploy-pins\.json .* it named its workers, so a smaller pool is not the run that was asked for/);
  // negative control: naming only boxes that do not differ runs
  const fine = await drive2803(["-e", "job=capture-only", "-e", "label=A11-263", "-e", "workers=a11y-worker-a,a11y-worker-b", "-e", "only=x"], { readDrift: async () => ({ drifting: ["a11y-worker-c"] }) });
  assert.equal(fine.exited, undefined);
  assert.doesNotMatch(String(fine.dispatched?.join(" ")), /drift_excluded/, "a box that differs but is not in the pool is not this run's");
});

test("A11-205: a pool in which EVERY box differs is refused, in the job's words, before the dispatch", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"], { readDrift: async () => ({ drifting: ["a11y-worker-a", "a11y-worker-b", "a11y-worker-c"] }) });
  assert.equal(seen.exited, 3);
  assert.equal(seen.dispatched, null);
  assert.match(seen.stderr, /REFUSING capture: every worker it needs differs from deploy-pins\.json \(a11y-worker-a, a11y-worker-b\)/);
});

test("A11-205: a drift read that cannot be made REFUSES -- could not ask is not may proceed -- before the check and the dispatch", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"], { readDrift: async () => ({ cannotAsk: "pnpm install --frozen-lockfile" }) });
  assert.equal(seen.exited, 3);
  assert.deepEqual(seen.events, ["wake", "drift"]);
  assert.match(seen.stderr, /REFUSING capture: could not ask whether the workers match deploy-pins\.json \(pnpm install --frozen-lockfile\)\. Could not ask is not may proceed\./);
});

test("A11-205: a job with no fleet demand, and a describe-only run, do not read the fleet for drift", async () => {
  for (const argv of [["-e", "job=train", "-e", "out=varied"], ["-e", "job=capture", "-e", "label=A11-263", "-e", "describe=1"]]) {
    const seen = await drive2803(argv, { readDrift: async () => { throw new Error("must not be asked"); } });
    assert.equal(seen.exited, undefined, argv.join(" "));
    assert.ok(!seen.events.includes("drift"), argv.join(" "));
  }
});

test("A11-205: only a CAPTURE-BEARING job asks: a diagnostic on a drifting box (capture-check, evidence-check) is not refused for it", async () => {
  const diagnostics = fleetDispatchingJobs(CATALOGUE).filter((job) => !captureBearingJobs(CATALOGUE).includes(job));
  assert.ok(diagnostics.length > 0, "premise: the catalogue has fleet jobs that are not capture-bearing");
  for (const job of diagnostics) {
    const seen = await drive2803(["-e", `job=${job}`, "-e", "worker=a11y-worker-a", "-e", "label=A11-263"], { readDrift: async () => { throw new Error(`${job} must not be asked`); } });
    assert.ok(!seen.events.includes("drift"), job);
    assert.doesNotMatch(seen.stderr, /drift|differs from deploy-pins/, job);
  }
  const capturing = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "only=x"], { readDrift: async () => NOTHING_DRIFTS });
  assert.ok(capturing.events.includes("drift"), "negative control: a capture-bearing job does ask");
});

test("A11-205: driftDecision is the same decision, pure: exclude, refuse a named pool, refuse an empty one, refuse an unreadable manifest", () => {
  const pool = [{ name: "a", url: "http://192.0.2.1:8765" }, { name: "b", url: "http://192.0.2.2:8765" }];
  assert.deepEqual(driftDecision({ job: "capture", pool, selected: false, reading: { drifting: ["b"] } }), { excluded: ["b"] });
  assert.deepEqual(driftDecision({ job: "capture", pool, selected: false, reading: { drifting: [] } }), { excluded: [] });
  assert.deepEqual(driftDecision({ job: "capture", pool, selected: false, reading: { drifting: ["not-in-this-pool"] } }), { excluded: [] });
  assert.match((driftDecision({ job: "capture", pool, selected: true, reading: { drifting: ["b"] } }) as { refusal: string }).refusal, /^REFUSING capture: b differs from/);
  assert.match((driftDecision({ job: "capture", pool, selected: false, reading: { drifting: ["a", "b"] } }) as { refusal: string }).refusal, /every worker it needs differs/);
  assert.match((driftDecision({ job: "capture", pool, selected: false, reading: { cannotAsk: "x" } }) as { refusal: string }).refusal, /could not ask/);
});

test("A11-205: a caller may not supply drift_excluded -- it is what lab:job read, and nothing else", async () => {
  const seen = await drive2803(["-e", "job=capture", "-e", "label=A11-263", "-e", "drift_excluded=[]"]);
  assert.equal(seen.exited, 3);
  assert.equal(seen.dispatched, null);
});

test("A11-205: useTimeArgs carries drift_excluded beside the other two, and renders nothing when nothing was held out", () => {
  assert.deepEqual(JSON.parse(useTimeArgs({ moved: {}, leftOut: [], driftExcluded: ["w"] })[1]), { drift_excluded: ["w"] });
  assert.deepEqual(useTimeArgs({ moved: {}, leftOut: [], driftExcluded: [] }), []);
  assert.deepEqual(useTimeArgs({ moved: {}, leftOut: [] }), [], "the argument is optional: every caller before this row is unchanged");
});

test("A11-205: the real entry hands run() the real drift reader, and run() has no default for it (a test cannot reach a box)", () => {
  const source = readFileSync(fileURLToPath(new URL("./lab-job.ts", import.meta.url)), "utf8");
  assert.match(source, /resolvePool: resolvePoolAtUseTime, readDrift: driftingBoxes, qualify, openIncident: openFleetBuildIncident \}\)/);
  assert.doesNotMatch(source, /readDrift = /, "a default would let a test that leaves it out reach the real fleet");
});

test("#2803: the real entry hands run() the real resolver, and run() has no default for it (a test cannot reach a socket)", () => {
  const source = readFileSync(fileURLToPath(new URL("./lab-job.ts", import.meta.url)), "utf8");
  assert.match(source, /resolvePool: resolvePoolAtUseTime, readDrift: driftingBoxes, qualify, openIncident: openFleetBuildIncident \}\)/);
  assert.doesNotMatch(source, /resolvePool = /, "a default would let a test that leaves it out reach the real neighbour table");
});

// The playbook half, rendered under ansible-playbook: the SAME tasks lifted byte for byte.
type Rendered = PoolRun & { named: string | null };

function runUseTime(extras: string[], hosts = { "a11y-worker-a": [], "a11y-worker-b": [], "a11y-worker-c": [] } as Record<string, string[]>): Rendered {
  const run = runPool(hosts, extras);
  return { ...run, named: null };
}

test("#2803 (rendered): a moved worker's resolved address is in `lab_fleet_workers`, not its pin",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const moved = runUseTime(["-e", JSON.stringify({ resolved_addresses: { "a11y-worker-b": MOVED_TO } })]);
    assert.equal(moved.status, 0, moved.output);
    assert.equal(moved.fleet, `http://192.0.2.10:8765,http://${MOVED_TO}:8765,http://192.0.2.12:8765`);
    assert.doesNotMatch(String(moved.fleet), /192\.0\.2\.11/, "the pin must be gone, or the run is aimed at the old address");
    const pinned = runUseTime([]);
    assert.equal(pinned.fleet, "http://192.0.2.10:8765,http://192.0.2.11:8765,http://192.0.2.12:8765",
      "positive control: with nothing resolved the list is the inventory's, so the line above is the override's doing");
  });

test("#2803 (rendered): a left-out worker is absent from the pool, and the others are not",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const run = runUseTime(["-e", JSON.stringify({ left_out_workers: ["a11y-worker-c"] })]);
    assert.equal(run.status, 0, run.output);
    assert.equal(run.fleet, "http://192.0.2.10:8765,http://192.0.2.11:8765");
    assert.deepEqual(run.selected, ["a11y-worker-a", "a11y-worker-b"]);
  });

test("A11-205 (rendered): a drift-excluded worker is absent from the pool, and the others are not",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const run = runUseTime(["-e", JSON.stringify({ drift_excluded: ["a11y-worker-b"] })]);
    assert.equal(run.status, 0, run.output);
    assert.equal(run.fleet, "http://192.0.2.10:8765,http://192.0.2.12:8765");
    assert.deepEqual(run.selected, ["a11y-worker-a", "a11y-worker-c"]);
    const none = runUseTime([]);
    assert.deepEqual(none.selected, ["a11y-worker-a", "a11y-worker-b", "a11y-worker-c"], "positive control: with nothing excluded the pool is the whole inventory");
  });

test("A11-205 (rendered): drift-excluded and left-out workers each leave, and together they leave only the box that is neither",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const run = runUseTime(["-e", JSON.stringify({ drift_excluded: ["a11y-worker-a"], left_out_workers: ["a11y-worker-c"] })]);
    assert.equal(run.status, 0, run.output);
    assert.deepEqual(run.selected, ["a11y-worker-b"]);
  });

test("A11-205 (rendered): drift_excluded is refused when it is not a list of inventory workers, by its own assert",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    for (const vars of [{ drift_excluded: ["not-a-worker"] }, { drift_excluded: "a11y-worker-b" }, { drift_excluded: ["a11y-worker-b", "192.0.2.5"] }]) {
      const run = runUseTime(["-e", JSON.stringify(vars)]);
      assert.notEqual(run.status, 0, `${JSON.stringify(vars)} must be refused: ${run.output}`);
      assert.equal(run.fleet, null);
      assert.match(run.output, /drift_excluded must list inventory worker names/);
    }
  });

test("A11-205 (rendered): every worker drift-excluded is the playbook's own empty-pool refusal, not an empty A11Y_WORKERS",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const run = runUseTime(["-e", JSON.stringify({ drift_excluded: ["a11y-worker-a", "a11y-worker-b", "a11y-worker-c"] })]);
    assert.notEqual(run.status, 0);
    assert.match(run.output, /there is no\s+capture pool|capture pool/);
  });

test("#2803 (rendered): an address that is not a bare IPv4, and a name that is not a worker, are each REFUSED",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const refused = [
      { resolved_addresses: { "a11y-worker-b": "192.0.2.99:9999" } },
      { resolved_addresses: { "a11y-worker-b": "evil.example" } },
      { resolved_addresses: { "a11y-worker-b": "" } },
      // Passes the fleet list's own `[0-9.]+` pattern, so ONLY this row's assert stands between it and the environment.
      { resolved_addresses: { "a11y-worker-b": "1.2.3.4.5" } },
      { resolved_addresses: { "a11y-worker-b": "..." } },
      { resolved_addresses: { "not-a-worker": MOVED_TO } },
      { resolved_addresses: ["a11y-worker-b"] },
      { left_out_workers: ["not-a-worker"] },
      { left_out_workers: "a11y-worker-c" },
    ];
    for (const vars of refused) {
      const run = runUseTime(["-e", JSON.stringify(vars)]);
      assert.notEqual(run.status, 0, `${JSON.stringify(vars)} must be refused: ${run.output}`);
      assert.equal(run.fleet, null, `${JSON.stringify(vars)} must not have built a pool`);
      assert.match(run.output, /resolved_addresses must map|left_out_workers must list/, `refused by its own assert, not by a later one: ${run.output}`);
    }
  });

// ---- #3289: `--qualify-sha` -- the caller of the qualification poster -----------------------------------
//
// The poster is the REAL `postQualificationStatus` with an injected `gh`, so the payloads under test are the
// shipped function's and nothing is posted. The dispatch, the poster and the record are recorders: the
// sequence is what is under test (pending BEFORE dispatch, the verdict AFTER, one re-run), not GitHub.

const QSHA = "308b2de5bbd8a1f0c4e7d9b3a6f2e1d0c9b8a7f6";
const INVOCATION = "0123456789abcdef0123456789abcdef";
const QARGV = ["-e", "job=gate-stability", "-e", "worker=a11y-worker-2", "-e", "row=3289", `--qualify-sha=${QSHA}`];
const QFLEET = [{ name: "a11y-worker-2", url: "http://192.0.2.2:8765" }];

type QRecord = Record<string, unknown> | undefined;
const record = (over: Record<string, unknown> = {}): QRecord => ({
  schema: 1, job: "gate-stability", row: 3289, invocation: INVOCATION, outcome: "success", exit: 0,
  commit: QSHA.slice(0, 12), ...over });
/** What the lab job exiting `code` leaves behind: the playbook's assert fails (2) for any code not in job_ok. */
const ended = (exit: number): { status: number; record: QRecord } => ({
  status: exit === 0 ? 0 : 2, record: record({ exit, outcome: exit === 0 ? "success" : "exit-code" }) });

type GhReply = { status: number | null; stdout: string; stderr: string; missing: boolean };
const GH_OK: GhReply = { status: 0, stdout: "{}", stderr: "", missing: false };
const GH_NO_CREDENTIAL: GhReply = { status: 4, stdout: "", stderr: "gh auth login", missing: false };

const QLAYER_REFS = { "nvda-worker": "a".repeat(40), "screenreader-fleet": "b".repeat(40) };

function qualifiedHarness(runs: { status: number; record: QRecord }[], ghReplies: GhReply[] = [], layerRefs?: Parameters<typeof withLayerRefs>[1]) {
  const events: string[] = [];
  const posts: { state: string; description: string }[] = [];
  const dispatched: string[][] = [];
  const said: string[] = [];
  let ended: { status: number; record: QRecord } | undefined;
  const gh = (args: string[]) => {
    const field = (name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
    posts.push({ state: field("state"), description: field("description") });
    events.push(`post:${field("state")}`);
    return ghReplies.shift() ?? GH_OK;
  };
  const dispatch = (forwarded: string[]) => {
    events.push("dispatch");
    dispatched.push(forwarded);
    ended = runs.shift();
    return ended?.status ?? 1;
  };
  const qualify = {
    post: (input: Parameters<typeof postQualificationStatus>[0]) => postQualificationStatus({ ...input, gh }),
    readRecord: () => ended?.record as never,
    layerRefs: layerRefs ?? (() => ({ layer_refs: QLAYER_REFS })),
    recordDir: () => ({ dir: "/nonexistent/lab-jobs" }),
    now: () => 0,
    say: (text: string) => { said.push(text); },
  };
  return { qualify, dispatch, events, posts, dispatched, said };
}

async function driveQualified(argv: string[], h: ReturnType<typeof qualifiedHarness>) {
  return run(argv, {
    catalogueText: CATALOGUE, readFleet: () => ({ refusal: null, workers: QFLEET }), openIncident: NO_OPEN_INCIDENT,
    dispatch: h.dispatch, qualify: h.qualify,
  });
}

test("#3289: a passing run says pending BEFORE the dispatch and success AFTER it, once", async () => {
  const h = qualifiedHarness([ended(0)]);
  const status = await driveQualified(QARGV, h);
  assert.deepEqual(h.events, ["post:pending", "dispatch", "post:success"]);
  assert.equal(status, 0);
  assert.match(h.posts[1].description, /^PASS gate:stability \(fleet part only\)/);
  assert.match(h.posts[1].description, new RegExp(`\\[gate-stability-${INVOCATION}\\]$`), "the lab run it names");
});

test("#3289: the lab is pinned to the sha, and the dispatch argv carries no flag of ours", async () => {
  const h = qualifiedHarness([ended(0)]);
  await driveQualified(QARGV, h);
  assert.equal(h.dispatched.length, 1);
  assert.ok(!h.dispatched[0].some((a) => a.startsWith("--qualify-sha")), "ansible-playbook would refuse an unknown flag");
  assert.equal(extraVars(h.dispatched[0]).ref, QSHA);
  assert.equal(extraVars(h.dispatched[0]).job, "gate-stability");
});

test("#3920: the dispatch names the layers the sha's lockfile pins, once, beside the ref, on the run and on the re-run", async () => {
  const h = qualifiedHarness([ended(1), ended(0)]);
  await driveQualified(QARGV, h);
  assert.equal(h.dispatched.length, 2);
  for (const argv of h.dispatched) {
    assert.ok(argv.includes(JSON.stringify({ layer_refs: QLAYER_REFS })), "the layers' pins are an -e of their own");
    assert.equal(argv.filter((a) => a.includes("layer_refs")).length, 1, "one -e, not one per attempt stacked");
    assert.equal(extraVars(argv).ref, QSHA);
  }
});

test("#3920: a pin with no tag refuses with exit 3 BEFORE `pending` is posted or anything is dispatched", async () => {
  const h = qualifiedHarness([ended(0)], [], () => ({ refusal: "layer nvda-worker is pinned at @a11ign/screenreader-worker@0.1.0 by the lockfile, and https://example.test/w.git holds no such tag." }));
  const realExit = process.exit;
  const realErr = process.stderr.write;
  let exited: number | undefined;
  let stderr = "";
  process.exit = ((code: number) => { exited = code; throw new Error(`exit ${code}`); }) as never;
  process.stderr.write = ((text: string) => { stderr += text; return true; }) as never;
  try {
    await driveQualified(QARGV, h);
  } catch (error) {
    if (!/^exit \d$/.test((error as Error).message)) throw error;
  } finally {
    process.exit = realExit;
    process.stderr.write = realErr;
  }
  assert.equal(exited, 3);
  assert.match(stderr, /REFUSING --qualify-sha=: layer nvda-worker is pinned at @a11ign\/screenreader-worker@0\.1\.0/);
  assert.deepEqual(h.events, [], "no post (so no pending left standing on the sha) and no dispatch");
});

test("#3920: only the real entry passes the lockfile reader, as it alone passes the poster", () => {
  const source = readFileSync(fileURLToPath(new URL("./lab-job.ts", import.meta.url)), "utf8");
  assert.match(source, /layerRefs: layerRefsFromLockfile,/);
});

test("#3289: a first failure is re-run ONCE, and a pass on the re-run follows it (failure, pending, success)", async () => {
  const h = qualifiedHarness([ended(1), ended(0)]);
  const status = await driveQualified(QARGV, h);
  assert.deepEqual(h.events, ["post:pending", "dispatch", "post:failure", "post:pending", "dispatch", "post:success"]);
  assert.equal(status, 0, "the command exits with the LAST run's status");
  assert.deepEqual(h.dispatched[0], h.dispatched[1], "the re-run is the same argv: nothing is softened");
});

test("#3289: a second failure STANDS, and there is never a third run", async () => {
  const h = qualifiedHarness([ended(1), ended(1), ended(0)]);
  const status = await driveQualified(QARGV, h);
  assert.deepEqual(h.posts.map((p) => p.state), ["pending", "failure", "pending", "failure"]);
  assert.equal(h.dispatched.length, 2, "ONE re-run; the third queued `ended(0)` must be unreachable");
  assert.equal(status, 2);
});

test("#3289: INCONCLUSIVE (exit 2) is a failure that says so, never a success and never a pending", async () => {
  const h = qualifiedHarness([ended(2), ended(2)]);
  await driveQualified(QARGV, h);
  assert.deepEqual(h.posts.map((p) => p.state), ["pending", "failure", "pending", "failure"]);
  assert.match(h.posts[1].description, /^INCONCLUSIVE gate:stability/);
});

test("#3289: the JOB's exit is read from the record, not from ansible-playbook's status (a FAIL is not INCONCLUSIVE)", async () => {
  // ansible-playbook exits 2 for ANY failed assert, so job exit 1 and job exit 2 look identical in `status`.
  const h = qualifiedHarness([{ status: 2, record: record({ exit: 1, outcome: "exit-code" }) }, { status: 2, record: record({ exit: 1, outcome: "exit-code" }) }]);
  await driveQualified(QARGV, h);
  assert.match(h.posts[1].description, /^FAIL gate:stability/);
  assert.doesNotMatch(h.posts[1].description, /INCONCLUSIVE/);
});

test("#3289: success needs the record, the commit, the exit AND the dispatch to agree -- each alone is a failure", () => {
  // POSITIVE CONTROL for the four refusals below: the same inputs with everything agreeing ARE a pass.
  assert.deepEqual(outcomeOf({ status: 0, record: record(), sha: QSHA }), { exitCode: 0 });
  const refused: [string, Parameters<typeof outcomeOf>[0]][] = [
    ["no record", { status: 0, record: undefined, sha: QSHA }],
    ["the lab ran another commit", { status: 0, record: record({ commit: "ffffffffffff" }), sha: QSHA }],
    ["no commit in the record", { status: 0, record: record({ commit: undefined }), sha: QSHA }],
    ["an EMPTY commit in the record", { status: 0, record: record({ commit: "" }), sha: QSHA }],
    ["record says 0 but the dispatch failed", { status: 2, record: record(), sha: QSHA }],
    ["record exit 0 with an outcome that is not success", { status: 0, record: record({ outcome: "timeout" }), sha: QSHA }],
    ["a non-integer exit", { status: 0, record: record({ exit: "0" }), sha: QSHA }],
  ];
  for (const [name, seen] of refused) assert.deepEqual(outcomeOf(seen), {}, name);
});

test("#3289: a run that leaves NO readable record is posted as a failure, never a success", async () => {
  const h = qualifiedHarness([{ status: 0, record: undefined }, { status: 0, record: undefined }]);
  await driveQualified(QARGV, h);
  assert.deepEqual(h.posts.map((p) => p.state), ["pending", "failure", "pending", "failure"]);
  assert.match(h.posts[1].description, /NO VERDICT/);
});

test("#3289: with NO usable credential it dispatches NOTHING (a 45-minute run whose start cannot be said is waste), and exits 3", async () => {
  const h = qualifiedHarness([ended(0)], [GH_NO_CREDENTIAL]);
  const status = await driveQualified(QARGV, h);
  assert.deepEqual(h.events, ["post:pending"]);
  assert.equal(status, 3, "exit 3 is the poster's `not yet`");
  assert.match(h.said.join(""), /no usable GitHub credential/);
  assert.match(h.said.join(""), /NOT dispatched/);
});

test("#3289: a verdict that cannot be posted is reported, the dispatch's own status is kept, and there is no re-run on it", async () => {
  const h = qualifiedHarness([ended(1), ended(0)], [GH_OK, GH_NO_CREDENTIAL]);
  const status = await driveQualified(QARGV, h);
  assert.deepEqual(h.events, ["post:pending", "dispatch", "post:failure"]);
  assert.equal(h.dispatched.length, 1);
  assert.equal(status, 2);
  assert.match(h.said.join(""), /NOT POSTED/);
});

test("#3289: a refusal BEFORE the dispatch leaves nothing standing on the sha (pending waits for the dispatch)", async () => {
  const h = qualifiedHarness([ended(0)]);
  const realExit = process.exit;
  const realErr = process.stderr.write.bind(process.stderr);
  let exited: number | undefined;
  process.exit = ((code: number) => { exited = code; throw new Error(`exit ${code}`); }) as typeof process.exit;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    await run(QARGV, {
      catalogueText: CATALOGUE, dispatch: h.dispatch, qualify: h.qualify, openIncident: NO_OPEN_INCIDENT,
      readFleet: () => ({ refusal: "no inventory on this host", workers: [] }),
    });
  } catch (error) {
    if (!/^exit \d$/.test((error as Error).message)) throw error;
  } finally {
    process.exit = realExit;
    process.stderr.write = realErr;
  }
  assert.equal(exited, 3);
  assert.deepEqual(h.events, [], "no post and no dispatch");
});

test("#3289: what cannot be a qualified run is refused with its reason, and an absent flag is no request at all", () => {
  const named = (job: string | undefined, over: { row?: string; ref?: string; describeOnly?: boolean; worker?: string; label?: string } = {}) =>
    ({ job, row: "3289", ref: undefined, worker: "a11y-worker-2", describeOnly: false, ...over });
  const flag = `--qualify-sha=${QSHA}`;
  assert.equal(qualificationRequest(["-e", "job=gate-stability"], named("gate-stability")), undefined);
  const refusal = (argv: string[], n: ReturnType<typeof named>) =>
    (qualificationRequest(argv, n) as { refusal?: string }).refusal ?? "";
  assert.match(refusal(["--qualify-sha=abc"], named("gate-stability")), /40-character/);
  assert.match(refusal([flag], named("stability")), /gate-stability alone/);
  assert.match(refusal([flag], named(undefined)), /gate-stability alone/);
  assert.match(refusal([flag], named("gate-stability", { describeOnly: true })), /describe-only/);
  assert.match(refusal([flag], named("gate-stability", { row: "" })), /needs -e row=<n>/);
  assert.match(refusal([flag], named("gate-stability", { row: "abc" })), /needs -e row=<n>/);
  assert.match(refusal([flag], named("gate-stability", { ref: "main" })), /different commit/);
  // #3988: the playbook refuses a launch without -e worker= AFTER `pending`, so it is refused here, before anything is posted.
  assert.match(refusal([flag], named("gate-stability", { worker: undefined })), /needs -e worker=<n>/);
  assert.match(refusal([flag], named("gate-stability", { worker: "" })), /needs -e worker=<n>/);
  // A11-263: a label that is not a ticket key is refused before `pending`, as the playbook would refuse it after.
  assert.match(refusal([flag], named("gate-stability", { label: "a b" })), /-e label=a b is not a ticket key/);
  assert.match(refusal([flag], named("gate-stability", { label: "" })), /is not a ticket key/);
  // POSITIVE CONTROL: the same request, accepted, with the flag stripped and the ref set from the sha.
  assert.deepEqual(qualificationRequest(["-e", "job=gate-stability", flag], named("gate-stability")),
    { sha: QSHA, row: 3289, argv: ["-e", "job=gate-stability", "-e", `ref=${QSHA}`, "-e", "label=qualify-3289"] });
  assert.deepEqual(qualificationRequest(["-e", "job=gate-stability", flag, "-e", `ref=${QSHA}`], named("gate-stability", { ref: QSHA })),
    { sha: QSHA, row: 3289, argv: ["-e", "job=gate-stability", "-e", `ref=${QSHA}`, "-e", "label=qualify-3289"] }, "a ref equal to the sha is not duplicated");
  // A11-263: the playbook REQUIRES a label for this job and refuses a launch without one after `pending` is posted, so a qualified run that names none is booked as qualify-<row>,
  // and one that names its own keeps it (and is not given a second).
  assert.deepEqual(qualificationRequest(["-e", "job=gate-stability", "-e", "label=A11-263", flag], named("gate-stability", { label: "A11-263" })),
    { sha: QSHA, row: 3289, argv: ["-e", "job=gate-stability", "-e", "label=A11-263", "-e", `ref=${QSHA}`] });
});

test("#3988: a launch with no -e worker= posts nothing and dispatches nothing; the same launch WITH one is announced", async () => {
  const withoutWorker = QARGV.filter((arg, i, all) => arg !== "worker=a11y-worker-2" && !(arg === "-e" && all[i + 1] === "worker=a11y-worker-2"));
  assert.ok(!withoutWorker.some((arg) => arg.startsWith("worker=")), "the control argv carries no worker");
  const refused = qualifiedHarness([ended(0)]);
  const realExit = process.exit;
  const realErr = process.stderr.write.bind(process.stderr);
  let exited: number | undefined;
  let stderr = "";
  process.exit = ((code: number) => { exited = code; throw new Error(`exit ${code}`); }) as typeof process.exit;
  process.stderr.write = ((chunk: string) => { stderr += chunk; return true; }) as typeof process.stderr.write;
  try {
    await run(withoutWorker, { catalogueText: CATALOGUE, dispatch: refused.dispatch, qualify: refused.qualify, readFleet: () => ({ refusal: null, workers: QFLEET }), openIncident: NO_OPEN_INCIDENT });
  } catch (error) {
    if (!/^exit \d$/.test((error as Error).message)) throw error;
  } finally {
    process.exit = realExit;
    process.stderr.write = realErr;
  }
  assert.equal(exited, 3);
  assert.match(stderr, /needs -e worker=<n>/);
  assert.deepEqual(refused.events, [], "no post and no dispatch");
  const started = qualifiedHarness([ended(0)]);
  await driveQualified(QARGV, started);
  assert.deepEqual(started.events.slice(0, 2), ["post:pending", "dispatch"], "POSITIVE CONTROL: with the worker, the run is announced");
});

test("#3289: `--qualify-sha` with no poster handed to run() throws; only the real entry passes one", async () => {
  await assert.rejects(run(QARGV, { catalogueText: CATALOGUE, readFleet: () => ({ refusal: null, workers: QFLEET }), dispatch: () => 0 }), /no poster/);
  const source = readFileSync(fileURLToPath(new URL("./lab-job.ts", import.meta.url)), "utf8");
  assert.match(source, /post: postQualificationStatus,/);
});

test("#3289: readRecordFrom reads THIS run's record: right job, right row, written after the dispatch began", () => {
  const dir = mkdtempSync(join(tmpdir(), "lab-jobs-"));
  const SINCE_S = 1_000;
  const write = (name: string, body: unknown, mtimeS: number) => {
    const path = join(dir, name);
    writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
    utimesSync(path, mtimeS, mtimeS);
  };
  try {
    write("gate-stability-old.json", record({ invocation: "old" }), SINCE_S - 10);
    write("gate-stability-other-row.json", record({ invocation: "other", row: 1 }), SINCE_S + 10);
    write("stability-wrong-job.json", record({ invocation: "wrong", job: "stability" }), SINCE_S + 10);
    write("gate-stability-garbage.json", "{not json", SINCE_S + 20);
    write("gate-stability-mine.json", record({ invocation: "mine" }), SINCE_S + 30);
    const said: string[] = [];
    const query = { job: "gate-stability", row: 3289, since: SINCE_S * 1000 };
    assert.equal(readRecordFrom(dir, query, (t) => said.push(t))?.invocation, "mine");
    assert.match(said.join(""), /gate-stability-garbage\.json does not parse/, "an unreadable record is named, not skipped silently");
    // Remove the one record that qualifies: the others must NOT stand in for it.
    rmSync(join(dir, "gate-stability-mine.json"));
    assert.equal(readRecordFrom(dir, query), undefined);
    assert.equal(readRecordFrom(join(dir, "absent"), query), undefined, "no directory yet is no record, not a throw");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#3289: there is no token file and no second credential: the poster never names one, and passes `gh` the environment untouched", () => {
  // The host's AMBIENT `gh`: it must not pick an account (`GH_CONFIG_DIR`, `GH_TOKEN`, `gh-api-budget.md`) or read a token file.
  const poster = readFileSync(fileURLToPath(new URL("./post-qualification-status.ts", import.meta.url)), "utf8");
  assert.doesNotMatch(poster, /GH_CONFIG_DIR\s*[:=]|GH_TOKEN\s*[:=]|process\.env\.GH_|qualification-status-token/);
  assert.doesNotMatch(poster, /spawnSync\("gh", args, \{[^}]*\benv\b/, "the default runner must pass the environment through untouched");
  // POSITIVE CONTROL: the patterns above are looking at the right file -- it does spawn `gh`.
  assert.match(poster, /spawnSync\("gh", args,/);
});

// ---- #3919: `pnpm run lab:job -- -e ...` hands the script a LEADING `--` ------------------------------------
//
// pnpm 10 keeps the `--` it was given, so the documented form reached `ansible-playbook` as
// `["--", "-e", ...]`, which reads `-e` as a playbook name. The strip is `run`'s first act, so
// `qualificationRequest` sees the stripped argv and no status is posted for a run that cannot begin.

const PNPM_FORM = ["--", "-e", "job=gate-stability", "-e", "worker=a11y-worker-2", "-e", "row=3289", "-e", "label=A11-263"];

async function dispatchedFor(argv: string[]): Promise<string[][]> {
  const dispatched: string[][] = [];
  await run(argv, {
    catalogueText: CATALOGUE, readFleet: () => ({ refusal: null, workers: QFLEET }), openIncident: NO_OPEN_INCIDENT,
    dispatch: (forwarded: string[]) => { dispatched.push(forwarded); return 0; },
  });
  return dispatched;
}

test("#3919: a leading `--` is dropped before the dispatch, so the documented pnpm form reaches ansible as `-e ...`", async () => {
  const dispatched = await dispatchedFor(PNPM_FORM);
  assert.deepEqual(dispatched, [PNPM_FORM.slice(1)]);
});

test("#3919: a leading `--` is dropped under `--qualify-sha` too, and the run is announced and dispatched as one that can begin", async () => {
  const h = qualifiedHarness([ended(0)]);
  const status = await driveQualified(["--", ...QARGV], h);
  assert.equal(status, 0);
  assert.deepEqual(h.events, ["post:pending", "dispatch", "post:success"]);
  assert.equal(h.dispatched[0][0], "-e", "the first thing ansible-playbook reads is a flag, not `--`");
  assert.ok(!h.dispatched[0].includes("--"));
});

test("#3919: a `--` NOT in first position is the caller's and is left alone", async () => {
  const argv = ["-e", "job=gate-stability", "-e", "worker=a11y-worker-2", "-e", "label=A11-263", "--", "extra"];
  assert.deepEqual(await dispatchedFor(argv), [argv]);
  assert.deepEqual(withoutLeadingSeparator(argv), argv);
});

test("#3919: only ONE leading `--` is the package manager's", () => {
  assert.deepEqual(withoutLeadingSeparator(["--", "--", "-e"]), ["--", "-e"]);
  assert.deepEqual(withoutLeadingSeparator([]), []);
});

test("A11-825 (rendered): a parked host is absent from the fleet list and from a count, and is refused when named",
  { skip: HAS_ANSIBLE ? undefined : NO_ANSIBLE }, () => {
    const hosts = { "a11y-worker-a": ['a11y_parked: "2026-12-22: no answer"'], "a11y-worker-b": [], "a11y-worker-c": [] };
    const whole = runPool(hosts);
    assert.equal(whole.status, 0, whole.output);
    assert.equal(whole.fleet, "http://192.0.2.11:8765,http://192.0.2.12:8765");
    assert.deepEqual(runPool(hosts, ["-e", "workers=1"]).selected, ["a11y-worker-b"]);
    for (const named of ["workers=a11y-worker-b,a11y-worker-a", "worker=a11y-worker-a"]) {
      const run = runPool(hosts, ["-e", named]);
      assert.notEqual(run.status, 0, `${named} was accepted`);
      assert.match(run.output, /a11y-worker-a is parked, 2026-12-22: no answer/);
      assert.equal(run.fleet, null);
    }
    assert.deepEqual(runPool(hosts, ["-e", "worker=a11y-worker-b"]).selected, ["a11y-worker-b", "a11y-worker-c"]);
  });

test("A11-825: lab:job wakes no parked box for the whole fleet or a count, and refuses one that is named", () => {
  const parked = { since: "2026-12-22", reason: "no answer" };
  const fleet = [{ name: "a11y-worker-2", url: "http://192.0.2.2:8765", parked }, { name: "a11y-worker-3", url: "http://192.0.2.3:8765" }];
  const demand = { fleet: true, selectable: true, named: true };
  const names = (vars: Record<string, string>) => {
    const needs = neededWorkers(demand, vars, fleet);
    return needs.refusal === null ? needs.needed.map((w) => w.name) : needs.refusal;
  };
  assert.deepEqual(names({}), ["a11y-worker-3"]);
  assert.deepEqual(names({ workers: "1" }), ["a11y-worker-3"]);
  assert.equal(names({ workers: "2" }), "REFUSING: -e workers=2 against a fleet of 1");
  const refused = "REFUSING: a11y-worker-2  parked since 2026-12-22: no answer";
  assert.equal(names({ worker: "a11y-worker-2" }), refused);
  assert.equal(names({ workers: "a11y-worker-3,a11y-worker-2" }), refused);
  assert.deepEqual(names({ worker: "a11y-worker-3" }), ["a11y-worker-3"]);
  assert.deepEqual(neededWorkers(demand, {}, fleet.slice(0, 1)), { refusal: "REFUSING: every box in the fleet is parked: a11y-worker-2  parked since 2026-12-22: no answer" });
});
