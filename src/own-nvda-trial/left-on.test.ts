/**
 * A11-1154: a put-back that stops says, for each box, what is still on it, and the command that finishes it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { commandRefusal } from "./play-args.ts";
import { leftOnMessage, putBackCommand, type Stopped } from "./left-on.ts";
import type { TrialRecord } from "../fleet-trials.ts";

const ARGS = ["--put-back", "--owner=A11-1138", "--limit=a11y-worker-6,a11y-worker-7", "--allow-protocol-change"];
const FINISH = "pnpm run fleet:own-nvda -- --put-back --owner=A11-1138 --limit=a11y-worker-6,a11y-worker-7 --allow-protocol-change";
const recordOf = (box: string, over: Partial<TrialRecord> = {}): TrialRecord =>
  ({ box, owner: "A11-1138", release: "manifest", code: "manifest", core: "manifest", startedAt: "2026-12-30T06:00:00.000Z", ownNvda: "nvda.zip (run 51)", ...over });

const stopped = (over: Partial<Stopped> = {}): Stopped => ({ args: ARGS, status: 2, play: "own-nvda.yml", playLeft: false, ...over });
const holding = (records: TrialRecord[]) => () => JSON.stringify(records);

test("A11-1154: each box is named with what is still on it, then the command that finishes", () => {
  assert.equal(leftOnMessage(stopped(), holding([recordOf("a11y-worker-6"), recordOf("a11y-worker-7", { release: "@a11ign/screenreader-worker@0.30.7" })])),
    "  the boxes are NOT all back (own-nvda.yml, exit 2).\n"
    + "  a11y-worker-6: the released worker is back; still on it: our NVDA nvda.zip (run 51), the trial record of A11-1138\n"
    + "  a11y-worker-7: still on it: the trial worker @a11ign/screenreader-worker@0.30.7, our NVDA nvda.zip (run 51), the trial record of A11-1138\n"
    + `Finish it with: ${FINISH}\n`);
});

test("A11-1154: a worker trial without our NVDA, a box with no record of the ticket, and another ticket's record", () => {
  const said = leftOnMessage(stopped(), holding([recordOf("a11y-worker-6", { release: "w@1", ownNvda: undefined }), recordOf("a11y-worker-7", { owner: "A11-9" })]));
  assert.match(said, /a11y-worker-6: still on it: the trial worker w@1, the trial record of A11-1138\n/);
  assert.match(said, /a11y-worker-7: no trial record of A11-1138 names it\n/);
});

test("A11-1154: records that cannot be read are said to be, with what this put-back had not done", () => {
  const down = () => { throw new Error("ssh: no route"); };
  assert.match(leftOnMessage(stopped(), down), /what is on a11y-worker-6, a11y-worker-7 could not be read \(ssh: no route\)\. Not done by this put-back: taking our NVDA off\./);
  assert.match(leftOnMessage(stopped({ play: "deploy.yml" }), () => "not json"), /could not be read \(.*is not JSON.*putting the released worker back and taking our NVDA off\./);
});

test("A11-1154: the records are captured from the control machine, not printed", () => {
  const asked: unknown[] = [];
  leftOnMessage(stopped(), (_command, options) => { asked.push(options); return "[]"; });
  assert.deepEqual(asked, [{ capture: true }]);
});

test("A11-1154: while a play may still run the command is for once it has ended", () => {
  assert.match(leftOnMessage(stopped({ playLeft: true }), holding([])), /A play may still be on the boxes\. Once it has ended, finish with: pnpm run/);
});

test("A11-1154: the command keeps the flags this run was given, and fleet:own-nvda takes it", () => {
  const args = [...ARGS, "--allow-offline=a11y-worker-2", "--allow-hold=12", "--layer-ref=nvda-worker=abc", "--ref=main", "--lease=x"];
  const command = putBackCommand(args);
  assert.match(command, /--allow-offline=a11y-worker-2 --allow-hold=12 --layer-ref=nvda-worker=abc --ref=main --allow-protocol-change$/);
  assert.equal(commandRefusal(command.split(" -- ")[1]!.split(" ")), null);
});
