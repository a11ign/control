/**
 * A11-1094: two writers of `trials.json`. The REAL commands (`flock`, `sha256sum`, the rename) run over a directory of this machine's, so nothing
 * here reaches a control plane.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRIALS_DIR, withTrials, withoutBoxes, type TrialRecord } from "../fleet-trials.ts";
import { TrialsKeptChanging, WRITE_ATTEMPTS, changeTrials } from "./trial-records.ts";

const record = (box: string): TrialRecord => ({ box, owner: "A11-1", release: "r@1", code: "c", core: "7".repeat(40), startedAt: "2026-12-28T00:00:00.000Z" });

function plane(records?: TrialRecord[]) {
  const root = mkdtempSync(join(tmpdir(), "trial-records-"));
  const file = join(root, "trials.json");
  if (records) writeFileSync(file, `${JSON.stringify(records, null, 2)}\n`);
  const ssh = (command: string) => execFileSync("sh", ["-c", command.replaceAll(TRIALS_DIR, root)], { encoding: "utf8" });
  return {
    ssh,
    boxes: () => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as TrialRecord[]).map((entry) => entry.box) : []),
    text: () => readFileSync(file, "utf8"),
    seed: (text: string) => writeFileSync(file, text),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

const book = (box: string) => (records: TrialRecord[]) => withTrials(records, [record(box)]);
const clear = (box: string) => (records: TrialRecord[]) => withoutBoxes(records, [box]);

/** Runs `second` between the first writer's read and its write: both have read the same text. */
function race(standing: TrialRecord[] | undefined, first: (records: TrialRecord[]) => TrialRecord[], second: typeof first): string[] {
  const control = plane(standing);
  try {
    let raced = false;
    changeTrials(control.ssh, (records) => {
      if (!raced) { raced = true; changeTrials(control.ssh, second); }
      return first(records);
    });
    return control.boxes();
  } finally { control.dispose(); }
}

test("A11-1094 two that end together both keep their change: two bookings, two clearings, one of each, and on no file yet", () => {
  assert.deepEqual(race([record("w2")], book("w3"), book("w4")), ["w2", "w3", "w4"]);
  assert.deepEqual(race([record("w2"), record("w3"), record("w4")], clear("w3"), clear("w4")), ["w2"]);
  assert.deepEqual(race([record("w2"), record("w3")], clear("w3"), book("w4")), ["w2", "w4"]);
  assert.deepEqual(race(undefined, book("w3"), book("w4")), ["w3", "w4"]);
});

test("A11-1094 a file that changes under every attempt fails with a clear message and keeps the other writer's text", () => {
  const control = plane([record("w2")]);
  try {
    let asked = 0;
    assert.throws(() => changeTrials(control.ssh, (records) => {
      asked += 1;
      control.seed(JSON.stringify([record(`other${asked}`)]));
      return book("w3")(records);
    }), (error: Error) => error instanceof TrialsKeptChanging && /changed under this command 10 times/.test(error.message));
    assert.equal(asked, WRITE_ATTEMPTS);
    assert.deepEqual(control.boxes(), [`other${WRITE_ATTEMPTS}`]);
  } finally { control.dispose(); }
});

test("A11-1094 nothing to write writes nothing, and a file that cannot be read is never written over", () => {
  const control = plane([record("w2")]);
  try {
    const before = control.text();
    changeTrials(control.ssh, () => null);
    assert.equal(control.text(), before);
    control.seed("{ half");
    const read = changeTrials(control.ssh, () => assert.fail("asked to change records nobody read"));
    assert.ok("unreadable" in read);
    assert.equal(control.text(), "{ half");
  } finally { control.dispose(); }
});
