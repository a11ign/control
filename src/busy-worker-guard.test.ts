/**
 * EVERY playbook that restarts a worker must first ask whether that worker is capturing.
 *
 * This is a DISCOVERING test, not a list of three assertions, and the reason is the defect it was written
 * for. On 2026-09-05 `sleep.yml` had the refusal and `provision-role.yml` had copied it, each carrying a
 * comment saying the check must be asked over HTTP "so the two cannot disagree about busy" -- and
 * `deploy.yml`, the one play that REBOOTS every guest it touches, had nothing. A `capture-real-pages` run
 * started one minute after a different one finished, the progress file still described the finished run,
 * the fleet read as free, and a deploy went out three minutes later. Twelve in-flight captures died:
 * "worker forgot capture <id> after accepting it -- it restarted mid-capture, so the work is gone".
 * `provision.yml` was unguarded too and nobody had noticed, because nothing was looking.
 *
 * That is this repo's most expensive recurring shape -- a remedy applied at some call sites and not all --
 * and its own stated remedy is to make the copies unable to disagree. A test naming `provision-role.yml`
 * by hand could never have seen `deploy.yml`; this one fails until a NEW worker playbook is classified.
 *
 * The exemptions are the interesting half and they are exemptions in the OPPOSITE direction: `recover.yml`
 * and `restart.yml` exist precisely to act on a worker that is busy AND WEDGED -- `busy: true` for three
 * and a half hours, every capture returning 429 because a hung capture never released the flag. Adding
 * this check to either would make the remedy refuse the only situation it is for.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ANSIBLE = fileURLToPath(new URL("../ansible/", import.meta.url));

/**
 * Why a worker-targeting playbook does not need the check. A REASON, never a bare name, so that removing
 * an entry means arguing with a sentence rather than deleting a string.
 */
const EXEMPT: Record<string, string> = {
  "recover.yml":
    "It exists to kill a worker that is busy and WEDGED -- a capture that began at 03:00 and was still "
    + "`current` at 06:32 with every readiness check green. Refusing on `busy` would refuse its only case.",
  "restart.yml":
    "The remedy for the wedge: /health answers but every capture returns 429 because a hung capture never "
    + "released `busy`. Same inversion as recover.yml -- `busy` is the symptom it treats.",
  "collect-logs.yml": "Reads files off the guest. Starts and stops nothing.",
  "nvda-relay-listener.yml": "Reads what listens on TCP 6837 (A11-813). It changes nothing and restarts nothing, so a capture under it is undisturbed.",
  "ssh-key.yml": "Writes an authorized_keys file. Does not touch the worker process.",
  "wake.yml": "Wake-on-LAN to a machine that is OFF. A worker that answers /health is not its subject.",
  "freeze.yml":
    "The daily freeze (A11-205) restarts nothing, installs nothing and never touches `msedge.exe`: it writes registry values, disables services and tasks, "
    + "and renames the Edge updater's files. It is MEANT to run on a box that is capturing, because a box that is always busy must still be frozen. Its Copilot "
    + "eviction (A11-604) stops only processes under a Copilot app's own install folder (never one shallower than four path parts) and on a box with nothing "
    + "to evict stops none; the booked daily run holds a `maintain` lease, so it does not run mid-capture.",
  "facts.yml":
    "The fleet facts read (A11-283) restarts nothing and changes nothing (`changed_when: false`, asserted by `facts-play.test.ts`): it only reads CIM, the TPM and Secure Boot. "
    + "The job service runs it under a `capture` lease it holds on the box, so no capture or deploy can start there while it reads.",
};

function playbooksTargetingWorkers(): string[] {
  return readdirSync(ANSIBLE)
    .filter((f) => f.endsWith(".yml") && !f.endsWith(".local.yml"))
    .filter((f) => f !== "inventory.yml" && f !== "requirements.yml")
    .filter((f) => /^\s{2}hosts:.*a11y_workers/m.test(readFileSync(ANSIBLE + f, "utf8")));
}

/** Comments describe the check; only the executable half performs it. */
function executable(file: string): string {
  return readFileSync(ANSIBLE + file, "utf8")
    .split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
}

test("every worker playbook either asks /health for `busy`, or is exempt with a reason", () => {
  const found = playbooksTargetingWorkers();
  assert.ok(found.length >= 6, `expected to discover the worker playbooks, found ${found.length}`);

  for (const file of found) {
    if (EXEMPT[file]) {
      assert.ok(EXEMPT[file].length > 40, `${file}: an exemption needs a reason, not a name`);
      continue;
    }
    const play = executable(file);
    assert.match(play, /\.json\.busy/,
      `${file} restarts a worker and never asks whether it is capturing. Either add the check (copy the `
      + `shape from sleep.yml) or add it to EXEMPT with the reason it does not need one.`);
    // Over HTTP from the control plane, which is the channel the DISPATCHER uses. Over SSH it would be a
    // different question answered a different way, and the two could then disagree about "busy".
    assert.match(play, /url: "http:\/\/\{\{ ansible_host \}\}:\{\{ a11y_port \}\}\/health"/,
      `${file} must ask over HTTP, the same channel the dispatcher asks on`);
  }
});

test("a play that would leave the fleet SPLIT fails hard; sleep, which cannot, only skips", () => {
  // The distinction is the point rather than an inconsistency. A half-slept fleet is harmless: some boxes
  // are off, some are on, and nothing about the evidence changes. A half-DEPLOYED fleet runs two
  // `codeVersion`s, which `assertFleetRunsThisCheckout` refuses at the start of every capture run; a
  // half-PROVISIONED one splits `provisionRevision`, a capture cache key and a fleet-consistency
  // MUST_MATCH field. Skipping the busy box in either case leaves you a stale fleet AND a destroyed run.
  for (const file of ["deploy.yml", "provision.yml", "provision-role.yml"]) {
    assert.match(executable(file), /ansible\.builtin\.fail:/, `${file} must FAIL on a busy worker`);
  }
  const sleep = executable("sleep.yml");
  assert.match(sleep, /a11y_force_sleep/, "sleep.yml skips a busy box and takes an explicit override");
});

test("#635: restart.yml refuses to report success if the OLD node process may still be serving", () => {
  // restart-worker.yml's stop-wait loop exits on a real positive verdict (node gone) OR a 30s timeout,
  // and explicitly names which one happened -- but nothing downstream READ that name, so a timeout and
  // a clean stop looked identical to every task after it. restart.yml is the one caller with no other
  // remedy for the resulting race (deploy.yml has verify-code.yml's code-mismatch reboot), so it must
  // fail outright on the "still running" outcome rather than report "serving again".
  const restart = executable("restart.yml");
  assert.match(restart, /ansible\.builtin\.fail:/,
    "restart.yml must FAIL when the worker task did not stop cleanly, not merely note it and continue");
  assert.match(restart, /worker_stop\.stdout is defined and 'still running' in worker_stop\.stdout/,
    "the refusal must actually read restart-worker.yml's own registered stop result");
});

test("#635: sleep.yml requires a SECOND non-200 read before reporting a worker powered down", () => {
  // A single failed health check is not a shutdown -- this fleet has its own measured precedent
  // (EHOSTUNREACH for 48 straight requests, then a healthy answer) for a lone dropped request reading
  // identically to a real power-off. `until: gone.status is not defined or gone.status != 200` alone
  // stops on the first one; the fix adds a confirmation read and requires both to agree.
  const sleep = executable("sleep.yml");
  assert.match(sleep, /register:\s*gone_confirmed/,
    "sleep.yml no longer confirms a non-200 read before believing the worker shut down");
  assert.match(sleep, /\(gone\.status \| default\(0\)\) != 200 and \(gone_confirmed\.status \| default\(0\)\) != 200/,
    "the Report task must require BOTH the wait loop's read and the confirmation read to agree before "
    + "saying 'powered down' -- one non-200 that the confirmation contradicts is a blip, not a shutdown");
});

test("the refusal is overridable, and the override is named in the message that refuses", () => {
  // A guard with no way past it is one people work around by other means -- this repo reached for
  // `A11Y_SKIP_VERIFY=1` six times in one evening for a refusal it did not understand. An override that
  // the refusal itself names is the difference between a deliberate act and a workaround.
  for (const [file, flag] of [
    ["deploy.yml", "a11y_force_deploy"], ["provision.yml", "a11y_force_provision"],
  ] as const) {
    const play = executable(file);
    assert.match(play, new RegExp(`not \\(${flag} \\| default\\(false\\) \\| bool\\)`),
      `${file} must be overridable with -e ${flag}=true`);
    assert.match(play, new RegExp(`-e ${flag}=true`),
      `${file}'s refusal message must name its own override, or nobody will find it`);
  }
});

test("every exemption names a playbook that exists, so the list cannot rot into a phantom", () => {
  const present = new Set(readdirSync(ANSIBLE));
  for (const file of Object.keys(EXEMPT)) {
    assert.ok(present.has(file), `EXEMPT names ${file}, which is not in ansible/ any more`);
  }
});

test("a refusal must HALT the play, not merely remove the host that refused", () => {
  // THE HOLE THIS CLOSES, found 2026-09-05 by an adversarial review of the commit that added the refusal.
  // Ansible removes a FAILED host from the remaining tasks and carries on with the others. So a per-host
  // `fail` in `pre_tasks` skipped the busy worker — no destroyed capture, which is half the point — and let
  // the other nine deploy and REBOOT, leaving two `codeVersion`s across the fleet. That is precisely the
  // outcome the refusal's own message claims to prevent, and it is why the guard alone is not the fix.
  //
  // The tests above could not see it: they match the literal string `ansible.builtin.fail:`, and a guard
  // that fires without halting is textually identical to one that works. "It fired" and "it stopped the
  // rollout" are different claims — the same distinction as `ok` versus `ready` on `/health`.
  //
  // `serial` does NOT substitute. `provision.yml`'s `serial: 1` halts only because a batch of one that
  // fails is 100% failed; `provision-role.yml` is DOCUMENTED to run with `--serial=0`, where one failure of
  // ten leaves nine to proceed. The property wanted is "abort on any host", which is what this directive
  // states outright and what `serial` only implies at batch size one.
  for (const file of ["deploy.yml", "provision-role.yml"]) {
    assert.match(executable(file), /^\s*any_errors_fatal:\s*true\s*$/m,
      `${file} refuses a busy worker per-host, and without \`any_errors_fatal: true\` that removes only `
      + "the refusing host — the rest of the fleet deploys and reboots, which is the split the refusal "
      + "exists to prevent.");
  }
  // provision.yml is the deliberate exception and the reason is worth pinning rather than remembering:
  // its `serial: 1` makes every batch a single host, so any failure IS a fully-failed batch and the play
  // ends. Adding the directive there would be correct and redundant; asserting the mechanism is what stops
  // somebody "tidying" the serial away and silently reopening this.
  assert.match(executable("provision.yml"), /^\s*serial:\s*1\s*$/m,
    "provision.yml relies on serial: 1 to halt on a refusal — if that changes it needs any_errors_fatal");
});
