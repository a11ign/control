/**
 * A11-834: A BOX THAT DOES NOT WAKE IS DROPPED BY NAME AND THE JOB RUNS ON THE REST, unless it asked for every box. The runner is real, and so is the
 * resolver with `chooseNamed`; only the wake itself is stood in for, so no packet is sent.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { wakeFleet } from "../fleet-wake.ts";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import { inventoryResolver } from "./boxes.ts";
import { main, realDeps, waitForJob } from "./cli.ts";
import type { Deps } from "./cli.ts";
import { ledgerClaims } from "./claims.ts";
import { remote } from "./remote.ts";
import { gate } from "./fake-fleet.ts";
import { PAGES, harness } from "./runner.fixture.ts";
import { until } from "./service-process.fixture.ts";
import { renderView } from "./view.ts";
import type { JobView } from "./view.ts";

const NAMES = ["w2", "w3", "w4"];
const inventory = () => NAMES.map((name, i) => ({ name, url: `http://10.0.0.${i + 2}:8765`, mac: `aa:bb:cc:dd:ee:0${i + 2}` })) as never;
const ADDRESS = /10\.0\.0\.\d/;
const NAMED = { kind: "named", names: NAMES } as const;

/** A failed job's `state.reason`, rendered status, `--json` and manifest, none of which may hold a box's address. */
function failureShown(t: ReturnType<typeof harness>, id: string): string[] {
  const view = JSON.parse(remote(["status", id], { store: t.store }).stdout) as JobView;
  const manifest = t.store.readManifest(id)!;
  const reason = t.state(id).reason!;
  assert.equal(view.reason, reason);
  assert.equal(manifest.reason, reason);
  return [reason, renderView(view).join("\n"), JSON.stringify(view), JSON.stringify(manifest)];
}

/** The CLI over a control plane that is a `node -e`: it prints `answer`, and says on stderr what it was sent. */
function cliDeps(answer: string, out: string[], err: string[] = []): Deps {
  const script = `process.stderr.write(require("fs").readFileSync(0, "utf8")); process.stdout.write(${JSON.stringify(answer)})`;
  return { ...realDeps(), askPage: async () => null, transport: () => ({ file: process.execPath, args: ["-e", script] }), out: (text) => out.push(text), err: (text) => err.push(text) };
}

/** A wake in which the boxes of `dead` never answer; it counts its calls and ends when `heldUntil` resolves. */
function waking(dead: string[], heldUntil?: Promise<unknown>) {
  const calls: string[][] = [];
  const wake = (async (targets) => {
    calls.push(targets.map((t) => t.name));
    await heldUntil;
    return targets.map((t) => dead.includes(t.name)
      ? { ...t, state: "no-answer", packets: 15, detail: `EHOSTUNREACH: connect EHOSTUNREACH ${t.host}:8765` }
      : { ...t, state: "woken", packets: 1 });
  }) as typeof wakeFleet;
  return { calls, boxes: inventoryResolver({ inventory, wake }) };
}

test("one dead box of several: every page is captured on the others, the job is done, and status, --json and the manifest name it with no address", async () => {
  const { boxes } = waking(["w3"]);
  const t = harness({ boxes });
  const id = t.submit(NAMED);
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.deepEqual(state.captures.map((c) => c.status), PAGES.map(() => "done"));
  assert.deepEqual([...new Set(t.asked.map((a) => a.box))].sort(), ["w2", "w4"], "the dead box is sent nothing");
  assert.deepEqual(state.dropped.map((d) => d.box), ["w3"]);
  assert.match(state.dropped[0]!.reason, /^did not come up when woken: 15 packets sent and NOTHING ANSWERED .*EHOSTUNREACH w3:8765/);

  const view = JSON.parse(remote(["status", id], { store: t.store }).stdout) as JobView;
  const manifest = t.store.readManifest(id)!;
  assert.deepEqual(view.dropped, state.dropped);
  assert.deepEqual(manifest.dropped, state.dropped);
  assert.ok(renderView(view).some((line) => line.startsWith("  dropped w3: did not come up when woken")));
  for (const shown of [renderView(view).join("\n"), JSON.stringify(view), JSON.stringify(manifest)]) assert.doesNotMatch(shown, ADDRESS);
  assert.deepEqual(t.ledger.held(), {}, "every box is let go, the dropped one included");

  const out: string[] = [];
  assert.equal(await waitForJob(cliDeps(JSON.stringify(view), out), id, 60_000), 0);
  assert.match(out.join(""), /done: 4 .*\nresults: .*\ndropped w3: did not come up when woken/);
  t.done();
});

test("one dead box of several, with every box asked for: the job fails with the wake's own reason and nothing is captured", async () => {
  const { boxes } = waking(["w3"]);
  const t = harness({ boxes });
  const id = t.submit(NAMED, { everyBox: true });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "failed");
  assert.match(state.reason!, /^did not come up when woken: w3: 15 packets sent and NOTHING ANSWERED .*EHOSTUNREACH w3:8765/);
  for (const shown of failureShown(t, id)) assert.doesNotMatch(shown, ADDRESS);
  assert.deepEqual(t.asked, []);
  t.done();
});

test("every box dead fails the job", async () => {
  const { boxes } = waking(NAMES);
  const t = harness({ boxes });
  const id = t.submit(NAMED);
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  assert.match(t.state(id).reason!, /^did not come up when woken: w2: 15 packets .*; w3: 15 packets .*; w4: 15 packets /);
  for (const shown of failureShown(t, id)) assert.doesNotMatch(shown, ADDRESS);
  t.done();
});

test("a named job fails on its dead box while another job holds a box it did not ask for, rather than waking it again and again", async () => {
  const { boxes } = waking(["w3"]);
  const t = harness({ boxes });
  assert.ok(t.ledger.tryTake({ id: "other", holder: "other", label: "A11-1", boxes: ["w9"], kind: "capture", ttlMs: 60_000 }).taken);
  const id = t.submit(NAMED, { everyBox: true });
  await t.drain();
  assert.equal(t.state(id).state, "failed");
  t.done();
});

test("a count job whose chosen box does not wake runs on the rest while another job holds a box", async () => {
  const resolver = waking([]).boxes;
  const short = { ...resolver, choose: async () => ({ chosen: { boxes: [{ name: "w2", url: "http://10.0.0.2:8765" }],
    dropped: [{ name: "w3", url: "http://10.0.0.3:8765", reason: "did not come up when woken: x" }], short: true, notes: [] } }) };
  const t = harness({ boxes: short });
  assert.ok(t.ledger.tryTake({ id: "other", holder: "other", label: "A11-1", boxes: ["w9"], kind: "capture", ttlMs: 60_000 }).taken);
  const id = t.submit({ kind: "count", count: 2 });
  await t.drain();
  assert.equal(t.state(id).state, "done");
  assert.deepEqual(t.state(id).dropped.map((d) => d.box), ["w3"]);
  t.done();
});

test("a group pinned to the dead box by a re-capture fails by name and is not moved; the others run", async () => {
  const { boxes } = waking(["w3"]);
  const t = harness({ boxes });
  const cases = [{ id: "a", url: PAGES[0]!, body: {}, group: "g1" }, { id: "b", url: PAGES[1]!, body: {}, group: "g2" }];
  const id = t.submit({ kind: "named", names: ["w2", "w3"] }, { pages: [], cases, groups: { g1: { box: "w2" }, g2: { box: "w3" } } });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.deepEqual(state.captures.map((c) => [c.case, c.box, c.status]), [["a", "w2", "done"], ["b", "w3", "failed"]]);
  assert.match(state.captures[1]!.error!, /^w3 left the fleet; group g2 is pinned to w3/);
  t.done();
});

test("two passes with one box left still run, and the job says two passes of a page can share a box", async () => {
  const { boxes } = waking(["w3"]);
  const t = harness({ boxes });
  const id = t.submit({ kind: "named", names: ["w2", "w3"] }, { passes: 2 });
  await t.drain();
  const state = t.state(id);
  assert.equal(state.state, "done");
  assert.equal(state.captures.filter((c) => c.status === "done" && c.box === "w2").length, PAGES.length * 2);
  assert.ok(state.notes.some((note) => /1 box came up for 2 passes/.test(note)), state.notes.join("; "));
  t.done();
});

/**
 * A wake that takes longer than the ledger's grace. The tick is held all the while, so only the timer keeps the job's place and a waiting job's place.
 * The ledger and the runner read a clock the test moves (A11-1248), so a busy host cannot lapse a place: each step of it is shorter than the grace, and
 * the next is taken only once both places are renewed at the new time.
 */
test("a wake longer than the ledger's grace: the job still starts, wakes its boxes once, and a job waiting behind it keeps its place", async () => {
  const graceMs = 300;
  let clock = Date.UTC(2026, 9, 25, 10);
  const now = () => clock;
  const woken = gate();
  const { boxes, calls } = waking(["w3"], woken.opened);
  const ledgerDir = mkdtempSync(join(tmpdir(), "dropped-at-start-"));
  const ledger = new LeaseLedger(join(ledgerDir, "ledger.json"), { now });
  const t = harness({ boxes, claims: ledgerClaims(ledger, { graceMs }), renewEveryMs: 50, now }, { ledger });
  const id = t.submit(NAMED);
  const behind = t.submit({ kind: "named", names: ["w2"] });
  const waiting = t.store.readRequest(behind);
  assert.ok(waiting?.ok);
  ledgerClaims(ledger, { graceMs }).enqueue(waiting.value);
  const drained = t.drain();
  await until("the wake to start", () => calls.length === 1);
  const started = clock;
  try {
    while (clock - started <= 3 * graceMs) {
      clock += 200;
      await until(`both places to be renewed ${clock - started} ms into the wake`, () =>
        ledger.queued().filter((w) => (w.id === id || w.id === behind) && w.expiresAt === clock + graceMs).length === 2, 10_000);
    }
  } finally {
    // The wake ends however the waits went: a run left in it holds its timer, and the file would never end to say what failed.
    woken.open();
    await drained;
  }
  assert.equal(t.state(id).state, "done");
  assert.deepEqual(calls[0], NAMES);
  assert.equal(calls.filter((c) => c.length === 3).length, 1, "the dead box is woken once, not on every retry");
  assert.ok(ledger.place(behind), "the waiting job is still in the queue, well past the grace");
  t.done();
  rmSync(ledgerDir, { recursive: true, force: true });
});

test("`--every-box` reaches the service as `everyBox`, and what the submit warned of reaches the caller", async () => {
  for (const flag of [["--every-box"], []]) {
    const err: string[] = [];
    const code = await main(["capture", "submit", "--pages", "https://x.test/a", "--boxes", "w2,w3", "--label", "A11-834", ...flag], cliDeps('{"id":"fj-x"}', [], err));
    assert.equal(code, 0, err.join(""));
    assert.equal((JSON.parse(err[0]!) as { everyBox?: boolean }).everyBox, flag.length ? true : undefined);
  }
});
