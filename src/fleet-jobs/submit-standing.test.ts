/**
 * THE LINE `submit` PRINTS ONCE IT HAS ASKED WHERE ITS JOB STANDS (A11-1065), over a transport that answers as the control plane would, on a clock handed in.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, realDeps } from "./cli.ts";
import type { Deps } from "./cli.ts";
import { standingLine, viewJob } from "./view.ts";
import type { JobView } from "./view.ts";
import type { JobRequest } from "./types.ts";

const ID = "fj-20261227T162125Z-2be7d4";
const NAMES = Array.from({ length: 10 }, (_, i) => `a11y-worker-${i + 6}`);
const request: JobRequest = { version: 1, id: ID, label: "A11-1052", pages: ["https://x.test/a"], boxes: { kind: "named", names: NAMES }, passes: 1, body: {},
  freeze: null, submittedBy: "t@h", submittedAt: "2026-12-27T16:21:25.000Z" };
const queuedView = (over: Partial<JobView> = {}): JobView => ({ ...viewJob({ request, state: null, cancelled: false, beat: null, now: 0 }), ...over });
const runningView = (on: number, awaiting: JobView["awaiting"] = null): JobView => queuedView({ state: "running", holding: { on, of: 10 }, awaiting });
const queue = (waitingOn: string[], heldBoxes: string[] = []) => ({ place: 3, of: 9, estimatedStart: null, estimateReason: "x", waitingOn, heldBoxes });
const HOLDER = "fleet-jobs:fj-other";

test("running and queued jobs each say how many boxes they are on and what they wait for", () => {
  assert.equal(standingLine(runningView(9, { count: 1, boxes: ["a11y-worker-15"], heldBy: [HOLDER] })), `running on 9 of 10 boxes; waits for a11y-worker-15, held by ${HOLDER}`);
  assert.equal(standingLine(runningView(10)), "running on 10 of 10 boxes");
  assert.equal(standingLine(runningView(8, { count: 2, boxes: [], heldBy: [] })), "running on 8 of 10 boxes; waits for 2 more boxes");
  assert.equal(standingLine(queuedView({ queue: queue([HOLDER], ["a11y-worker-15"]) })), `queued on 0 of 10 boxes, place 3 of 9; waits for a11y-worker-15, held by ${HOLDER}`);
  assert.equal(standingLine(queuedView({ queue: { ...queue([]), place: 1, of: 1 } })), "queued on 0 of 10 boxes, place 1 of 1; its boxes are being woken and checked");
  assert.equal(standingLine(queuedView({ state: "failed", reason: "no box" })), "failed: no box");
  assert.equal(standingLine(queuedView({ state: "running", holding: { on: 1, of: null } })), "running on 1 box");
});

/** `submit` against a transport whose `status` answers each of `answers` in turn (the last for ever), or ends with `code`. */
async function submit(answers: JobView[], { code = 0, args = [] as string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fleet-standing-"));
  const sent = join(dir, "sent.json");
  const clock = { at: 0 };
  let asked = 0;
  let out = "";
  let err = "";
  const slept: number[] = [];
  const deps: Deps = { ...realDeps(), out: (text) => { out += text; }, err: (text) => { err += text; }, readFile: () => "https://x.test/a", submitter: () => "t@h",
    now: () => clock.at, sleep: async (ms) => { slept.push(ms); clock.at += ms; },
    transport: ([command]) => {
      if (command === "submit") return { file: "sh", args: ["-c", 'cat > "$0"; echo \'{"id":"' + ID + '"}\'', sent] };
      const answer = answers[Math.min(asked++, answers.length - 1)];
      return { file: process.execPath, args: ["-e", code ? `process.stderr.write("the control plane is away"); process.exit(${code})` : `process.stdout.write(${JSON.stringify(JSON.stringify(answer))})`] };
    } };
  const exit = await main(["capture", "submit", "--pages", "https://x.test/a", "--label", "A11-1052", "--boxes", NAMES.join(","), ...args], deps);
  const payload = existsSync(sent) ? JSON.parse(readFileSync(sent, "utf8")) as Record<string, unknown> : null;
  rmSync(dir, { recursive: true, force: true });
  return { exit, out, err, asked, slept, clock, payload };
}

test("submit prints the ID first and alone, then asks every 2 s until the job runs", async () => {
  const run = await submit([queuedView(), queuedView(), runningView(10)]);
  assert.equal(run.exit, 0, run.err);
  assert.equal(run.out, `${ID}\n`);
  assert.equal(run.err.trimEnd().split("\n").at(-1), "running on 10 of 10 boxes");
  assert.deepEqual(run.slept, [2000, 2000]);
});

test("submit gives up after 10 seconds and says the job is queued", async () => {
  const run = await submit([queuedView({ queue: queue([HOLDER], ["a11y-worker-15"]) })]);
  assert.equal(run.exit, 0);
  assert.equal(run.clock.at, 10_000);
  assert.match(run.err, /^queued on 0 of 10 boxes, place 3 of 9; waits for a11y-worker-15, held by fleet-jobs:fj-other$/m);
});

test("submit exits 0 when its job's state cannot be read, and says so", async () => {
  const run = await submit([], { code: 255 });
  assert.equal(run.exit, 0);
  assert.equal(run.out, `${ID}\n`);
  assert.match(run.err, new RegExp(`^submitted, but its state could not be read: the control plane is away; ask with fleet job status ${ID}$`, "m"));
});

test("--all-at-once is sent with the job, and refused beside `ready`", async () => {
  assert.equal((await submit([runningView(10)], { args: ["--all-at-once"] })).payload?.allAtOnce, true);
  assert.equal((await submit([runningView(10)])).payload?.allAtOnce, undefined);
  const refused = await submit([runningView(10)], { args: ["--all-at-once", "--boxes", "ready"] });
  assert.equal(refused.exit, 2);
  assert.equal(refused.payload, null);
  assert.match(refused.err, /--all-at-once is for a number of boxes or box names/);
});

test("`ready` is submitted without the option, and --every-box is sent with the job", async () => {
  assert.equal((await submit([runningView(10)], { args: ["--boxes", "ready"] })).exit, 0);
  assert.equal((await submit([runningView(10)], { args: ["--every-box"] })).payload?.everyBox, true);
  assert.equal((await submit([runningView(10)])).payload?.everyBox, undefined);
});
