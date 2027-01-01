/** A11-1248: a failed control-plane unit that is about no box is an alert, and one that cannot be asked about is never silence. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { failedUnitAlerts } from "./failed-units.ts";
import type { Ask } from "./failed-units.ts";

const UNIT = "a11y-gate-heartbeat.service";
const NOW = new Date("2027-01-01T12:00:00.000Z");
const ENDED = Date.parse("2027-01-01T11:59:00.000Z");
const FAILED_MESSAGE = "d9b373ed55a64feb8242e02dbe79a49c";

/** systemd and its journal, as the two commands answer. */
function host({ active, result = "success", last }: { active: string; result?: string; last?: { MESSAGE_ID: string; UNIT_RESULT?: string } }) {
  const asked: string[][] = [];
  const ask: Ask = (file, args) => {
    asked.push([file, ...args]);
    if (file === "systemctl") return `ActiveState=${active}\nResult=${result}\nInactiveEnterTimestamp=@${ENDED / 1000}\n`;
    return last ? `${JSON.stringify({ ...last, __REALTIME_TIMESTAMP: String(ENDED * 1000) })}\n` : "";
  };
  return { asked, ask };
}

const alerts = (ask: Ask) => failedUnitAlerts({ now: NOW, ask });
const FAILED = [{ box: `control-machine:${UNIT}`, condition: "off-build", since: new Date(ENDED).toISOString(), check: "unit",
  reason: `${UNIT} failed (result exit-code). See: journalctl -u ${UNIT} -n 30 on the control plane` }];

test("a failed heartbeat is one entry, since its run ended, with systemd's result and where to read the journal", () => {
  const { ask, asked } = host({ active: "failed", result: "exit-code" });
  assert.deepEqual(alerts(ask), FAILED);
  assert.deepEqual(asked.map(([file]) => file), ["systemctl"]);
  assert.ok(asked[0]!.includes("--timestamp=unix"), "the time is asked for in the form that is read");
  assert.equal(asked[0]!.at(-1), UNIT, "the heartbeat is what is watched");
});

test("a failure systemd gives no time or result word for is still listed, as of now", () => {
  const bare: Ask = () => "ActiveState=failed\nResult=\nInactiveEnterTimestamp=\n";
  assert.deepEqual(alerts(bare), [{ ...FAILED[0], since: NOW.toISOString(), reason: FAILED[0]!.reason.replace("exit-code", "unknown") }]);
  assert.deepEqual(alerts(host({ active: "activating", last: { MESSAGE_ID: FAILED_MESSAGE } }).ask), [{ ...FAILED[0], reason: FAILED[0]!.reason.replace("exit-code", "unknown") }]);
});

test("each unit given is asked about, and each failed one is an entry of its own", () => {
  const boxes = failedUnitAlerts({ now: NOW, ask: host({ active: "failed" }).ask, units: ["one.service", "two.service"] }).map(({ box }) => box);
  assert.deepEqual(boxes, ["control-machine:one.service", "control-machine:two.service"]);
});

test("a healthy heartbeat is none", () => {
  assert.deepEqual(alerts(host({ active: "inactive" }).ask), []);
});

test("a heartbeat running again is judged by its last finished run, which the journal holds", () => {
  for (const active of ["activating", "deactivating"]) {
    assert.deepEqual(alerts(host({ active, last: { MESSAGE_ID: FAILED_MESSAGE, UNIT_RESULT: "exit-code" } }).ask), FAILED, active);
    assert.deepEqual(alerts(host({ active, last: { MESSAGE_ID: "7ad2d189f7e94e70a38c781354912448" } }).ask), [], `${active} after a success`);
    assert.deepEqual(alerts(host({ active }).ask), [], `${active} with no run finished yet`);
  }
});

test("a systemd that cannot be asked is an entry that says so, and carries nothing of the error", () => {
  for (const ask of [(() => { throw new Error("ssh root@192.0.2.9: token abc123"); }) as Ask, (() => "") as Ask]) {
    assert.deepEqual(alerts(ask), [{ box: `control-machine:${UNIT}`, condition: "off-build", since: NOW.toISOString(), check: "unit",
      reason: `systemd could not be asked whether ${UNIT} failed. See: journalctl -u ${UNIT} -n 30 on the control plane` }]);
  }
});
