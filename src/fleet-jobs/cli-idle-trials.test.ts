/**
 * WHAT `fleet job status` SAYS OF IDLE TRIAL BOXES A QUEUED JOB COULD USE (A11-1159), through the `fleet` command with its route turned back into this
 * process's own `remote`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { ledgerClaims } from "../fleet-jobs/claims.ts";
import { HOLDER, MIN, T0, at, named, rig } from "../fleet-trial-waits/waits.fixture.ts";
import { EXIT, main, realDeps } from "./cli.ts";
import { remote } from "./remote.ts";
import type { JobRequest } from "./types.ts";

type Rig = ReturnType<typeof rig>;
type Reply = { stdout: string; stderr: string; code: number };
const incident = () => rig({ boxes: ["w10", "w14"] });

/** A queued job for two boxes, 19 minutes after both trial boxes were last used. */
function waiting(t: Rig): string {
  const before = t.job(named("w10", "w14"), { submittedAt: at(T0 - 30 * MIN) });
  t.state(before, ["w10", "w14"].map((box) => ({ box, finishedAt: at(T0 - 19 * MIN) })), { state: "done" });
  const id = t.job({ kind: "count", count: 2 }, { label: "A11-1158" });
  ledgerClaims(t.ledger).enqueue((t.store.readRequest(id) as { ok: true; value: JobRequest }).value);
  return id;
}

/** `fleet job status`, with `trial-idle` answered by `second` when given. */
async function status(t: Rig, id: string, { json = false, second }: { json?: boolean; second?: Reply } = {}) {
  const calls: string[] = [];
  let out = "";
  const code = await main(["job", "status", id, ...(json ? ["--json"] : [])], { ...realDeps(), now: t.now, out: (text) => { out += text; }, err: () => {},
    transport: (args) => {
      calls.push(args[0]!);
      const result = args[0] === "trial-idle" && second ? second : remote(args, t.deps);
      const script = "const [o, e, c] = process.argv.slice(1); process.stdout.write(o); process.stderr.write(e); process.exitCode = Number(c);";
      return { file: process.execPath, args: ["-e", script, result.stdout, result.stderr, String(result.code)] };
    } });
  return { code, out, calls };
}

const queueOf = (out: string) => (JSON.parse(out) as { queue: Record<string, unknown> }).queue;

test("the waiting job's status names the idle trial boxes, who holds them and for how long they stood", async () => {
  const t = incident();
  const id = waiting(t);
  const said = await status(t, id);
  assert.equal(said.code, EXIT.OK);
  assert.match(said.out, /\nidle on a trial, so not for this job: w10, w14 \(A11-1050, idle 19 min\); only A11-1050 puts them back\n$/);
  const json = queueOf((await status(t, id, { json: true })).out);
  assert.deepEqual(json.idleTrials, ["w10", "w14"].map((box) => ({ box, holder: HOLDER, idleSince: at(T0 - 19 * MIN) })));
  assert.equal(json.place, 1, "the rest of the queue's fields stand");
  t.done();
});

test("one box, or boxes idle for different times, are worded so", async () => {
  const t = incident();
  const id = waiting(t);
  const reply = (boxes: [string, number][]): Reply => ({ code: 0, stderr: "",
    stdout: JSON.stringify({ unread: null, starved: [{ id, label: "A11-1158", boxes: boxes.map(([box, ago]) => ({ box, holder: HOLDER, idleSince: at(T0 - ago * MIN) })) }] }) });
  assert.match((await status(t, id, { second: reply([["w10", 5]]) })).out, /: w10 \(A11-1050, idle 5 min\); only A11-1050 puts it back\n/);
  assert.match((await status(t, id, { second: reply([["w10", 5], ["w14", 12]]) })).out, /w10, w14 \(A11-1050, idle 5 to 12 min\)/);
  t.done();
});

test("a job that is not starved, and an answer from before `starved`, add nothing", async () => {
  const t = incident();
  const id = waiting(t);
  const without = queueOf((await status(t, id, { json: true, second: { code: 0, stderr: "", stdout: JSON.stringify({ unread: null }) } })).out);
  assert.deepEqual([without.idleTrials, without.idleTrialsUnread], [undefined, undefined]);
  t.setTrials([]);
  const said = await status(t, id);
  assert.doesNotMatch(said.out, /idle on a trial|cannot be told/);
  assert.equal(queueOf((await status(t, id, { json: true })).out).idleTrials, undefined);
  t.done();
});

test("when the idle boxes cannot be told, the status still answers, and one line says why", async () => {
  const t = incident();
  const id = waiting(t);
  const failures: [Reply | undefined, RegExp][] = [
    [{ code: 2, stdout: "", stderr: "no route\nmore\n" }, /^no route/],
    [{ code: 0, stdout: "nonsense", stderr: "" }, /did not answer JSON/],
    [undefined, /trials\.json is not JSON/],
  ];
  writeFileSync(t.trialsPath, "{");
  for (const [second, why] of failures) {
    const said = await status(t, id, { second });
    assert.equal(said.code, EXIT.OK);
    const line = /\nidle trial boxes cannot be told: (.*)\n$/.exec(said.out);
    assert.match(line![1]!, why);
    assert.match(queueOf((await status(t, id, { json: true, second })).out).idleTrialsUnread as string, why);
  }
  t.done();
});

test("a running or ended job, and a queued one that is being cancelled, asks no second time", async () => {
  const t = incident();
  const id = waiting(t);
  const cancelled = t.job({ kind: "count", count: 1 }, { label: "A11-9" });
  t.store.markCancelled(cancelled, at(T0));
  assert.deepEqual((await status(t, cancelled)).calls, ["status"]);
  for (const state of ["running", "done"] as const) {
    t.state(id, [], { state });
    assert.deepEqual((await status(t, id)).calls, ["status"], state);
  }
  t.done();
});
