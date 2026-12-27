/**
 * THE QUEUE OF 2026-12-27 (A11-1065), replayed: twelve one-box jobs on two boxes, and behind them a job that named ten boxes, one of which those jobs
 * held. Nine boxes stood idle. A real store and a real ledger, a clock handed in, and captures that take as long as they took that day.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { staticResolver } from "./fake-fleet.ts";
import { flush, harness } from "./runner.fixture.ts";
import { newJobId } from "./store.ts";
import type { CaptureResult } from "./runner.ts";
import type { Box, JobRequest } from "./types.ts";

type OneBox = { job: string; submittedAt: string; captures: number };
const queue = JSON.parse(readFileSync(new URL("./fixtures/a11-1065-queue-2026-12-27.json", import.meta.url), "utf8")) as {
  captureMinutes: number; fleet: string[]; oneBoxJobs: Record<string, OneBox[]>; bigJob: { submittedAt: string; pages: number; passes: number };
};
const MIN = 60_000;
const HOLDING = Object.keys(queue.oneBoxJobs);
const pagesOf = (prefix: string, n: number): string[] => Array.from({ length: n }, (_, i) => `https://x.test/${prefix}/${i}`);

/** The queue as it was, run until the big job has ended or `minutes` have passed. */
async function replay({ tenth, allAtOnce }: { tenth: string; allAtOnce?: true }) {
  const clock = { at: Date.parse(queue.bigJob.submittedAt) };
  const open: { at: number; end: () => void }[] = [];
  const capture = (): Promise<CaptureResult> => new Promise((resolve) => {
    open.push({ at: clock.at + queue.captureMinutes * MIN, end: () => resolve({ status: 200, json: { transcript: [] } }) });
  });
  const fleet: Box[] = queue.fleet.map((name) => ({ name, url: `http://127.0.0.1:1/${name}` }));
  const t = harness({ boxes: staticResolver(fleet), capture, now: () => clock.at });
  const submit = (at: string, names: string[], pages: string[], passes: number): string => {
    const over: Partial<JobRequest> = { id: newJobId(new Date(at)), submittedAt: new Date(at).toISOString(), pages, passes, ...(allAtOnce ? { allAtOnce } : {}) };
    return t.submit({ kind: "named", names }, over);
  };
  const oneBox = Object.fromEntries(HOLDING.map((box) => [box, queue.oneBoxJobs[box]!.map((j) => submit(j.submittedAt, [box], pagesOf(j.job, j.captures), 1))]));
  const ten = queue.fleet.filter((name) => !HOLDING.includes(name)).concat(tenth);
  const big = submit(queue.bigJob.submittedAt, ten, pagesOf("big", queue.bigJob.pages), queue.bigJob.passes);
  const running = (): string[] => [big, ...Object.values(oneBox).flat()].filter((id) => t.store.readState(id)?.ok && t.state(id).state === "running");
  /** The boxes with a capture of the big job on them now. */
  const atWorkForBig = (): string[] => t.store.readState(big)?.ok ? t.state(big).captures.filter((c) => c.status === "dispatched").map((c) => c.box).sort() : [];
  const minute = async (): Promise<void> => {
    clock.at += MIN;
    for (const due of open.filter((o) => o.at <= clock.at)) { open.splice(open.indexOf(due), 1); due.end(); }
    await flush();
    await t.runner.tick();
    await flush();
  };
  await t.runner.tick();
  await flush();
  return { ...t, clock, big, oneBox, ten, running, atWorkForBig, minute };
}

for (const tenth of HOLDING) {
  const idle = queue.fleet.filter((name) => !HOLDING.includes(name)).sort();
  test(`2026-12-27, tenth box ${tenth}: the nine idle boxes all capture for the big job, and each one-box job keeps its turn`, async () => {
    const r = await replay({ tenth });
    assert.equal(idle.length, 9);
    assert.deepEqual(r.atWorkForBig(), idle);
    assert.deepEqual(r.state(r.big).awaiting?.boxes, [tenth]);
    for (let i = 0; i < 180 && r.running().length; i++) await r.minute();
    assert.equal(r.state(r.big).state, "done", r.state(r.big).reason ?? "");
    assert.equal(r.state(r.big).captures.filter((c) => c.status === "done").length, 60);
    const bigEnd = Math.max(...r.state(r.big).captures.map((c) => Date.parse(c.finishedAt!)));
    assert.ok(bigEnd - Date.parse(queue.bigJob.submittedAt) <= 45 * MIN, "it did not wait two hours for the tenth box");
    for (const box of HOLDING) {
      const jobs = r.oneBox[box]!.map((id) => r.state(id));
      assert.ok(jobs.every((s) => s.state === "done" && s.boxes.join() === box));
      const spans = jobs.map((s) => [Math.min(...s.captures.map((c) => Date.parse(c.startedAt!))), Math.max(...s.captures.map((c) => Date.parse(c.finishedAt!)))] as const);
      spans.slice(1).forEach(([start], i) => assert.ok(start >= spans[i]![1], `${box}: job ${i + 2} started after job ${i + 1} ended`));
    }
    r.done();
  });

  test(`2026-12-27, tenth box ${tenth}: with --all-at-once the same queue leaves the nine idle, which was the fault`, async () => {
    const r = await replay({ tenth, allAtOnce: true });
    for (let i = 0; i < 60; i++) await r.minute();
    assert.equal(r.store.readState(r.big), null);
    assert.deepEqual(r.atWorkForBig(), []);
    r.done();
  });
}
