/** What a draining service renews (A11-1068). That the boxes stay booked through a real drain is `move-version.test.ts`'s. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renewUnfinished, renewingWhile } from "./drain.ts";
import { JobStore } from "./store.ts";

const NOW = Date.parse("2026-12-27T10:00:00.000Z");
const id = (n: number): string => `fj-20261227T100000Z-00000${n}`;

function storeOf(states: (Record<string, unknown> | string | null)[]) {
  const store = new JobStore(mkdtempSync(join(tmpdir(), "drain-")));
  states.forEach((state, i) => {
    store.writeRequest({ version: 1, id: id(i), label: "x", pages: ["p"], boxes: { kind: "count", count: 1 }, passes: 1, body: {}, freeze: null, submittedBy: "x", submittedAt: "2026-12-27T10:00:00.000Z" });
    if (state !== null) writeFileSync(join(store.jobDir(id(i)), "state.json"), typeof state === "string" ? state : JSON.stringify({ version: 1, ...state }));
  });
  return store;
}

test("every unfinished job is renewed, a running one with the end of the captures that have a box, and a finished or unreadable one is not", () => {
  const capture = (box: string, over: Record<string, unknown> = {}) => ({ page: "p", pass: 1, file: "f", box, status: "pending", ...over });
  const took = capture("w2", { status: "done", startedAt: "2026-12-27T09:59:00.000Z", finishedAt: "2026-12-27T09:59:10.000Z" });
  const store = storeOf([null, { state: "running", captures: [took, capture("w2"), capture(""), capture(""), capture("")] }, { state: "done", captures: [] }, "{ not json"]);
  const renewed: [string, number | null][] = [];
  try {
    renewUnfinished({ store, claims: { renew: (job, end) => { renewed.push([job, end]); } }, now: () => NOW, log: () => {} });
    assert.deepEqual(renewed, [[id(0), null], [id(1), NOW + 10_000]], "the three captures that have no box yet are not in the end");
  } finally { rmSync(store.dir, { recursive: true, force: true }); }
});

test("a renewal that throws is said, and the jobs after it are still renewed", () => {
  const store = storeOf([null, null]);
  const lines: string[] = [];
  const renewed: string[] = [];
  try {
    renewUnfinished({ store, claims: { renew: (job) => { if (job === id(0)) throw new Error("the ledger is busy"); renewed.push(job); } }, now: () => NOW, log: (line) => lines.push(line) });
    assert.deepEqual(renewed, [id(1)]);
    assert.deepEqual(lines, [`${id(0)}: the lease was not renewed, and will be tried again: the ledger is busy`]);
  } finally { rmSync(store.dir, { recursive: true, force: true }); }
});

test("it renews at once and again while the work goes on, and not after it has ended", async () => {
  let renewals = 0;
  let atStart = 0;
  await renewingWhile(async () => {
    atStart = renewals;
    // Waits for the renewals themselves: a loaded host fires a timer late, so no fixed time holds a number of them.
    for (const giveUp = Date.now() + 10_000; renewals < 3 && Date.now() < giveUp;) await new Promise((resolve) => setTimeout(resolve, 5));
  }, () => { renewals += 1; }, 10);
  assert.equal(atStart, 1, "before the work has had time to run");
  assert.ok(renewals > 2, `${renewals} renewals`);
  const ended = renewals;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(renewals, ended);
});
