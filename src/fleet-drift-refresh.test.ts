/**
 * A11-951: after a put-back, the drift record is re-taken for the boxes the deploy read back.
 *
 * Nothing here reaches a control plane: the transport is a stand-in that answers as the remote command does, the clock line first and the record after it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { retakeDriftRecord, retakeDriftRecordFor } from "./fleet-drift-refresh.ts";

const ASKED = "2026-12-23T03:35:00.000Z";
const LATER = "2026-12-23T03:35:09.000Z";
const EARLIER = "2026-12-23T03:17:00.000Z";

const recap = (...boxes: string[]) => `PLAY RECAP *********\n${boxes.map((box) => `${box} : ok=12 changed=3 unreachable=0 failed=0\n`).join("")}`;
const served = (box: string) => `ok: [${box}] => { "msg": "${box} at abc serving aaaa (expected aaaa)" }\n`;
const PUT_BACK = `PLAY [deploy] ***\n${served("a11y-worker-14")}${recap("a11y-worker-14")}`;

const record = (fields: Record<string, unknown> = {}) => JSON.stringify({ checkedAt: LATER, differences: [], unreachable: [], skipped: {}, parked: [], unreadable: null, ...fields });
const difference = (box: string, extra: Record<string, unknown> = {}) => ({ box, field: "NVDA", has: "2025.1", wants: "2026.3", carried: false, since: LATER, ...extra });

/** `retakeDriftRecord` against a control plane that answers each start with the next of `answers` (the last repeats). */
function retaken(answers: (string | Error)[], log = PUT_BACK) {
  const calls: { command: string; options: unknown }[] = [];
  const written = { out: "", err: "" };
  const real = { out: process.stdout.write, err: process.stderr.write };
  process.stdout.write = ((chunk: unknown) => { written.out += String(chunk); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => { written.err += String(chunk); return true; }) as typeof process.stderr.write;
  try {
    retakeDriftRecord(log, (command, options) => {
      const answer = answers[Math.min(calls.length, answers.length - 1)]!;
      calls.push({ command, options });
      if (typeof answer !== "string") throw answer;
      return `${ASKED}\n${answer}`;
    });
  } finally {
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
  return { ...written, calls };
}

const STARTING = "  re-taking the drift record for a11y-worker-14 (each attempt can take up to 10 minutes)\n";
const NOT_RETAKEN = /NOT re-taken: .*on the control plane: systemctl start a11y-fleet-drift\.service/;

test("A11-951: a box read back starts the unit once, reads the record where the check writes it, and bounds the attempt at 10 minutes", () => {
  const { out, err, calls } = retaken([record()]);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.command, /^date -u \S+; systemctl start a11y-fleet-drift\.service >&2; cat \/root\/control\/runs\/fleet-drift\.json$/);
  assert.deepEqual(calls[0]!.options, { capture: true, timeoutMs: 600_000 });
  assert.equal(out, `${STARTING}  drift record re-taken at ${LATER}: a11y-worker-14 on the manifest\n`);
  assert.equal(err, "");
});

test("A11-951: an interrupted run, a box stopped before it reported, and a failed box start nothing", () => {
  for (const log of ["", `PLAY [deploy] ***\n${served("a11y-worker-14")}`, recap("a11y-worker-14"),
    `${served("a11y-worker-14")}PLAY RECAP ***\na11y-worker-14 : ok=2 changed=0 unreachable=0 failed=1\n`]) {
    assert.deepEqual(retaken([record()], log).calls, [], log);
  }
});

test("A11-951: a record read at the very moment of the request is fresh", () => {
  assert.equal(retaken([record({ checkedAt: ASKED })]).calls.length, 1);
});

test("A11-951: a record older than the request causes exactly one more start, and the second reading counts", () => {
  const joined = retaken([record({ checkedAt: EARLIER }), record()]);
  assert.equal(joined.calls.length, 2);
  assert.match(joined.out, /a11y-worker-14 on the manifest/);
  const stuck = retaken([record({ checkedAt: EARLIER })]);
  assert.equal(stuck.calls.length, 2);
  assert.match(stuck.err, NOT_RETAKEN);
  assert.match(stuck.err, /still older than the request after 2 starts/);
  assert.equal(stuck.out, STARTING);
});

test("A11-951: an ssh failure, a timeout and a record that is not JSON each say NOT re-taken, without the ssh command line, and do not throw", () => {
  const failed = Object.assign(new Error("Command failed: ssh -i /root/.ssh/secret-key"), { status: 255, stderr: "warning\nssh: connect timed out\n" });
  const slow = Object.assign(new Error("spawnSync ssh ETIMEDOUT"), { code: "ETIMEDOUT" });
  for (const [answer, why] of [[failed, /ssh: connect timed out\./], [slow, /did not end within 10 minutes/], ["{oops", /not a drift record/]] as const) {
    const { out, err, calls } = retaken([answer]);
    assert.match(err, NOT_RETAKEN);
    assert.match(err, why);
    assert.doesNotMatch(err, /secret-key/);
    assert.equal(out, STARTING);
    assert.equal(calls.length, 1);
  }
});

test("A11-951: a box that still differs is named with the difference, and only the other is called on the manifest", () => {
  const log = `${served("a11y-worker-14")}${served("a11y-worker-16")}${recap("a11y-worker-14", "a11y-worker-16")}`;
  const { out } = retaken([record({ differences: [difference("a11y-worker-14"), difference("a11y-worker-3")] })], log);
  assert.match(out, /STILL OFF THE MANIFEST, jobs will be refused there: a11y-worker-14 NVDA has 2025\.1, the manifest wants 2026\.3\n/);
  assert.match(out, /: a11y-worker-16 on the manifest\n/);
  assert.doesNotMatch(out, /a11y-worker-14 on the manifest|a11y-worker-3/);
});

test("A11-951: a box the check did not read is named as not read, never as on the manifest", () => {
  const carried = [difference("a11y-worker-14", { carried: true })];
  for (const [fields, why] of [
    [{ unreachable: ["a11y-worker-14"], differences: carried }, "it did not answer"],
    [{ unreachable: ["a11y-worker-14"], skipped: { "a11y-worker-14": "under maintenance by A11-9" } }, "under maintenance by A11-9"],
    [{ unreachable: ["a11y-worker-14"], skipped: { "a11y-worker-14": "under maintenance by A11-9" }, differences: carried },
      "under maintenance by A11-9; jobs are still refused there on its last reading"],
    [{ parked: ["a11y-worker-14"] }, "parked"],
    [{ asked: ["a11y-worker-3"] }, "it is not in the inventory the check reads"],
  ] as const) {
    assert.equal(retaken([record(fields)]).out, `${STARTING}  drift record re-taken at ${LATER}: a11y-worker-14 was NOT read (${why})\n`);
  }
});

test("A11-951: a manifest that could not be read is said with its reason, and no box is called on the manifest", () => {
  const { out } = retaken([record({ unreadable: "deploy-pins.json is not JSON" })]);
  assert.equal(out, `${STARTING}  drift record re-taken at ${LATER}, but nothing was compared (deploy-pins.json is not JSON): a11y-worker-14 not shown on the manifest\n`);
});

test("A11-951: a difference in a field this checkout does not know is what the job service refuses, so the box is not called on the manifest", () => {
  const { out } = retaken([record({ differences: [difference("a11y-worker-14", { field: "Firmware" })] })]);
  assert.match(out, /STILL OFF THE MANIFEST, jobs will be refused there: a11y-worker-14 off the manifest: Firmware is 2025\.1, the manifest wants 2026\.3\n/);
  assert.doesNotMatch(out, /a11y-worker-14 on the manifest/);
});

test("A11-1094: two put-backs asking together: the second reading is judged against the FIRST request, not its own", () => {
  const answers = ["2026-12-28T12:00:10.000Z\n2026-12-28T12:00:00.000Z", "2026-12-28T12:03:00.000Z\n2026-12-28T12:02:00.000Z"];
  let asked = 0;
  const out: string[] = [];
  const real = { out: process.stdout.write, err: process.stderr.write };
  const keep = ((chunk: unknown) => { out.push(String(chunk)); return true; }) as typeof process.stdout.write;
  process.stdout.write = keep;
  process.stderr.write = keep;
  try {
    retakeDriftRecordFor(["a11y-worker-7"], () => {
      const [requested, checkedAt] = answers[asked++]!.split("\n");
      return `${requested}\n${JSON.stringify({ checkedAt, differences: [], unreachable: [], unreadable: null, parked: [], skipped: {}, asked: [] })}`;
    });
  } finally {
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
  assert.equal(asked, 2);
  assert.match(out.join(""), /drift record re-taken at 2026-12-28T12:02:00\.000Z/);
});
