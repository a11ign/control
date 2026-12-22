import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { deployedToNothing } from "./fleet-playbook.ts";

const ANSIBLE = join(import.meta.dirname, "../ansible");

/**
 * A DEPLOY TO NOTHING IS NOT A SUCCESSFUL DEPLOY, and ansible cannot tell you that.
 *
 * Measured 2026-09-06. The control plane's checkout pulled main; `inventory.yml` is untracked and
 * gitignored, so the pull DELETED it there. `fleet:deploy` then printed `skipping: no hosts matched` and
 * **exited 0**, and the wrapper reported completion. Ten workers untouched.
 *
 * Ansible's exit status answers "did the tasks I ran fail". With no hosts there are no tasks, so 0 is a
 * true answer to a question nobody asked — the shape this repo records more than any other, arriving in
 * the one command that puts code on the machines that produce all the evidence.
 *
 * The only thing that caught it was `worker:code` run out of habit. Without that the next capture would
 * have refused with `10 stale worker(s)`, an hour later, pointing at the fleet rather than at the deploy.
 */

/**
 * VERBATIM, and restored to verbatim by #515. `e435ac17` rewrote the path inside this transcript along
 * with every other occurrence of the product's name — so a log this file calls `real`, in a test whose
 * name calls it "the real log", asserted a path ansible never printed. A recorded transcript is EVIDENCE:
 * it says what a tool actually said, and a rename sweep editing it makes the record claim something that
 * did not happen. Same class as the ten eval fixtures whose capture `url` was rewritten in the same
 * commit. If a future sweep offers to update this string, the answer is no — it is not a name we own,
 * it is something ansible said on 2026-09-06.
 */
test("the real log that exited 0 is refused, and names the inventory it could not parse", () => {
  const real = [
    "[WARNING]: Unable to parse /root/a11y-witness/packages/control/ansible/inventory.yml as an inventory source",
    "[WARNING]: No inventory was parsed, only implicit localhost is available",
    "[WARNING]: Could not match supplied host pattern, ignoring: a11y_workers",
    "PLAY [Deploy the worker code to the fleet]",
    "skipping: no hosts matched",
  ].join("\n");
  const why = String(deployedToNothing(real) ?? "");
  assert.ok(why, "the exact log that shipped nothing and exited 0 must be refused");
  assert.match(why, /inventory\.yml could not be parsed/);
  assert.match(why, /CONTROL PLANE/, "it must say WHICH machine, since the file is fine on the laptop");
});

test("each cause is named separately — they need different fixes", () => {
  // Unparseable, absent, and a pattern matching nothing are three causes of one silence. Collapsing them
  // into "no hosts" would leave the reader to guess which, which is what the message exists to prevent.
  assert.match(String(deployedToNothing("Could not match supplied host pattern, ignoring: a11y_workers\nskipping: no hosts matched")),
    /host pattern 'a11y_workers' matched nothing/);
  assert.match(String(deployedToNothing("No inventory was parsed\nprovided hosts list is empty")),
    /no inventory was parsed/);
  assert.match(String(deployedToNothing("skipping: no hosts matched")),
    /does not say why/, "an unexplained zero-host run is still refused, and says it is unexplained");
});

test("a run whose recap shows a host that ran is NOT refused, whatever the inventory warned first", () => {
  // 2026-10-17, patch.yml --limit a11y-worker-12: the in-tree fallback inventory was absent, the installed one matched,
  // the box patched (ok=18 failed=0) and the wrapper still called it a run that reached no hosts, so the window went unrecorded.
  const log = [
    "[WARNING]: Unable to parse /root/control/ansible/inventory.yml as an inventory source",
    "skipping: no hosts matched",
    "PLAY [Install the pending quality updates on every worker, one box at a time]",
    "PLAY RECAP",
    "a11y-worker-12             : ok=18   changed=4    unreachable=0    failed=0    skipped=8    rescued=0    ignored=0",
  ].join("\n");
  assert.equal(deployedToNothing(log), null);
  assert.ok(deployedToNothing("[WARNING]: Unable to parse /x/inventory.yml as an inventory source\nskipping: no hosts matched\nPLAY RECAP\n"),
    "positive control: the same warnings with an empty recap are still refused");
});

test("an ok= count outside a PLAY RECAP is not proof of a host", () => {
  // reviewer-control-117: `noise: ok=1` anywhere in the journal used to lift the refusal.
  assert.ok(deployedToNothing("skipping: no hosts matched\nnoise: ok=1"), "no recap at all: still refused");
  assert.ok(deployedToNothing("skipping: no hosts matched\nnoise: ok=1\nPLAY RECAP\n"),
    "an ok= line ABOVE an empty recap is still refused");
  assert.equal(deployedToNothing("skipping: no hosts matched\nPLAY RECAP\na11y-worker-12 : ok=18 changed=4 failed=0"), null,
    "positive control: the same shape under the heading is accepted");
});

test("a healthy deploy is NOT refused", () => {
  // The half that makes the guard usable: a real run must pass, or it gets bypassed within a day.
  assert.equal(deployedToNothing("PLAY RECAP\na11y-worker-2 : ok=18 changed=5 unreachable=0 failed=0"), null);
  assert.equal(deployedToNothing(""), null);
  assert.equal(deployedToNothing(undefined as never), null);
});

/**
 * Playbooks that target `a11y_workers` and are dispatched somewhere OTHER than `fleet-playbook.ts`, or
 * not at all. Declared so a NEW one cannot hide among them.
 *
 * My first version of the test below asserted that every such playbook must be named in the wrapper. That
 * premise is simply false — this repo has several dispatchers on purpose — and the test found four
 * playbooks one at a time while I widened an exemption list to accommodate a rule that was wrong. Naming
 * the dispatcher is the honest property; "must be in the wrapper" was me asserting a design that is not
 * the design.
 */
const DISPATCHED_ELSEWHERE: Record<string, string> = {
  "facts.yml":
    "the fleet job service runs it (`src/fleet-facts/read.ts`, one `--limit <box>` play per box, A11-283), not the deploy wrapper. A run that resolves no box cannot exit 0 having "
    + "done nothing: its first play includes `require-inventory-group.yml` on localhost, and the job reads a box that is missing from the play's `stats` as a failed read.",
  "own-nvda.yml":
    "run by hand on the control plane against NAMED boxes while our NVDA is on trial (A11-814): it refuses a run without `--limit` or one that names every worker, so it "
    + "must not be one typo from `fleet:deploy`. A limit that names no worker is refused by a play over every host, which `--limit` cannot empty while it matches anything.",
  "nvda-relay-listener.yml":
    "a read-only reading run by hand on the control plane (A11-813). It cannot exit 0 having read nothing unseen: its first play includes `require-inventory-group.yml` on "
    + "localhost, and each box it read prints its own line.",
  "wake.yml": "`fleet:wake` runs it through `fleet-wake.ts`, its own dispatcher.",
  "ssh-key.yml": "bootstrap, run once by hand when a box is first built; there is no fleet to be stale.",
  "restart.yml":
    "EXEMPT BY DESIGN, the same reason it is exempt from the busy-worker guard: it acts on a worker that "
    + "is busy AND wedged, so a refusal would block its only case.",
  "provision.yml":
    "SUPERSEDED — `fleet:provision` runs `provision-role.yml`. Kept while parity with the PowerShell path "
    + "is proven (`roles/worker/`'s README says not to delete either until then), reachable from no script.",
  "update-origin-remote.yml":
    "#325's scripted fleet-remote change for the org transfer -- a deliberate ONE-TIME operation run by "
    + "hand on transfer day, never through the routine deploy wrapper. Wiring it into `fleet-playbook.ts` "
    + "would make an org-move-only command reachable from the same surface as every ordinary deploy, "
    + "which is exactly the wrong affordance for something that must never run twice by accident.",
  "auth-leak-check.yml":
    "run BY HAND on the control plane against ONE named box (`-l` is asserted), never through the routine deploy "
    + "wrapper: it stops the worker and starts a credential-bearing process, so it must not be one typo from "
    + "`fleet:deploy`. A run that resolves no worker cannot exit 0 having done nothing: its first play includes "
    + "`require-inventory-group.yml` on localhost, and the play after it asserts exactly one host (#2399).",
  "reset-checkout.yml":
    "one-time, run by hand at transfer step 8 (#1547, #63): it moves every worker and the control plane onto "
    + "a named commit of the REWRITTEN history, which `deploy.yml`'s `--ff-only` rightly refuses. Reachable "
    + "from the routine deploy wrapper, a history reset would sit one typo away from every ordinary deploy, "
    + "for the same reason update-origin-remote.yml is kept off it.",
};

test("every a11y_workers playbook is dispatched by the wrapper (and so refuses) or is declared elsewhere", () => {
  const playbooks = readdirSync(ANSIBLE).filter((f) => f.endsWith(".yml"));
  const targeting = playbooks.filter((f) =>
    /^\s*hosts:\s*"?a11y_workers(?:\{\{.*\}\})?"?\s*$/m.test(readFileSync(join(ANSIBLE, f), "utf8")));
  // ANTI-VACUITY: a change to the `hosts:` spelling would make this examine nothing and pass.
  assert.ok(targeting.length >= 5,
    `only ${targeting.length} playbook(s) target a11y_workers; the scan has gone blind rather than the `
    + "fleet being small.");

  const wrapper = readFileSync(join(import.meta.dirname, "fleet-playbook.ts"), "utf8");
  // The refusal must actually be wired into the wrapper, or "dispatched by the wrapper" proves nothing.
  assert.match(wrapper, /deployedToNothing\(outcome\.log\)/,
    "the wrapper must CALL the refusal; naming the playbooks is not the guard");

  const unaccounted = targeting
    .filter((f) => !new RegExp(f.replace(".", "\\.")).test(wrapper))
    .filter((f) => !(f in DISPATCHED_ELSEWHERE))
    .sort();
  assert.deepEqual(unaccounted, [],
    "these target the fleet, are not dispatched through the wrapper that refuses a zero-host run, and are "
    + "declared nowhere. Say which dispatcher runs each — a playbook nobody can name a runner for is one "
    + "that exits 0 having done nothing:\n  " + unaccounted.join("\n  "));
});

test("nothing is declared elsewhere that the wrapper actually dispatches", () => {
  // The stale half: an entry claiming another dispatcher, for a playbook the wrapper has since adopted,
  // would exempt it from the check it now passes.
  const wrapper = readFileSync(join(import.meta.dirname, "fleet-playbook.ts"), "utf8");
  const wrongly = Object.keys(DISPATCHED_ELSEWHERE)
    .filter((f) => new RegExp(f.replace(".", "\\.")).test(wrapper)).sort();
  assert.deepEqual(wrongly, [],
    "these are declared as dispatched elsewhere but the wrapper names them; delete the entry: " + wrongly.join(", "));
});
