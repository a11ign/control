/**
 * THE JOB SERVICE MOVES TO A NEW VERSION WHILE JOBS RUN (A11-1068). Two version folders of this repository's own source and a link to one of them, as on the control
 * machine; the service is a real process started through the link, stopped by SIGTERM in the middle of a capture and started again after the link has moved.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxGitEnv } from "../git-safe-env.ts";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import { ledgerPathIn } from "../fleet-leases/paths.ts";
import { ledgerClaims } from "./claims.ts";
import { staticResolver } from "./fake-fleet.ts";
import { startService } from "./service.ts";
import { newJobId } from "./store.ts";
import { STORE_VERSION } from "./types.ts";
import { TSX, cleanUp, fleet, fleetCommand, fleetOf, leasesIn, pagesFile, startServiceProcess, stateOf, store, storeDir, until } from "./service-process.fixture.ts";
import type { FakeWorker } from "./fake-fleet.ts";
import { MODULES } from "../checkout-follow/sandbox.fixture.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const made: string[] = [];
after(async () => {
  await cleanUp();
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** `current` -> one of two version folders, each a repository with a commit of its own, so the heartbeat can say which one runs. */
function versionFolders() {
  const root = mkdtempSync(join(tmpdir(), "fleet-jobs-versions-"));
  made.push(root);
  const git = (cwd: string, ...args: string[]): string => {
    const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", env: sandboxGitEnv() });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.trim();
  };
  const build = (name: string): { folder: string; commit: string } => {
    const folder = join(root, name);
    cpSync(join(ROOT, "src"), join(folder, "src"), { recursive: true });
    writeFileSync(join(folder, "package.json"), `{"type":"module"}\n`);
    symlinkSync(MODULES, join(folder, "node_modules"));
    writeFileSync(join(folder, "version"), name);
    git(folder, "init", "--quiet");
    git(folder, "add", "version");
    git(folder, "commit", "--quiet", "-m", name);
    return { folder, commit: git(folder, "rev-parse", "HEAD") };
  };
  const one = build("one");
  const two = build("two");
  const current = join(root, "current");
  symlinkSync(one.folder, current);
  return {
    one, two,
    program: join(current, "src/fleet-jobs/service.fixture.ts"),
    switchTo: (folder: string) => { symlinkSync(folder, `${current}.next`); renameSync(`${current}.next`, current); },
  };
}

const SHORT_LEASE = { FIXTURE_COMMIT_OF_CHECKOUT: "1", FIXTURE_LEASE_GRACE_MS: "1500", FIXTURE_RENEW_EVERY_MS: "200" };
const submit = async (dir: string, names: string[], boxes: string, label = "A11-1068"): Promise<string> => {
  const ran = await fleet(dir, ["capture", "submit", "--pages", pagesFile(dir, names), "--boxes", boxes, "--label", label]);
  assert.equal(ran.code, 0, ran.stderr);
  return ran.stdout.trim();
};
/**
 * A job for NAMED boxes, written where a submit writes it. `fleet capture submit` checks such a name against the control plane's inventory, over ssh, which no test may
 * depend on.
 */
let booked = 0;
const book = (dir: string, pages: string[], boxes: string[]): string => {
  const at = new Date(Date.now() + booked);
  const id = newJobId(at, () => (booked++).toString(16).padStart(3, "0"));
  store(dir).writeRequest({ version: STORE_VERSION, id, label: "A11-1068", pages: pages.map((name) => `https://pages.test/${name}`), boxes: { kind: "named", names: boxes }, passes: 1,
    body: {}, freeze: null, submittedBy: "t@h", submittedAt: at.toISOString() });
  return id;
};
const recordsOf = (dir: string, id: string): string[] => readdirSync(join(dir, id, "results")).filter((file) => file !== "manifest.json");
const beat = (dir: string): { commit: string; drains?: boolean } => JSON.parse(readFileSync(join(dir, "service.json"), "utf8")) as { commit: string; drains?: boolean };
const ledger = (dir: string): LeaseLedger => new LeaseLedger(ledgerPathIn(leasesIn(dir)), { log: () => {} });
const askedFor = (workers: FakeWorker[]): string[] => workers.flatMap((w) => w.asked).sort();
const urls = (names: string[]): string[] => names.map((name) => `https://pages.test/${name}`).sort();

test("a job under way: the service moves to a new version, no finished capture is lost or made twice, the job ends complete and a `job wait` begun before it ends well", async () => {
  const workers = await fleetOf(2, { durationMs: 2500 });
  const dir = storeDir();
  const versions = versionFolders();
  const first = await startServiceProcess(dir, workers, { program: versions.program, env: SHORT_LEASE });
  assert.equal(beat(dir).commit, versions.one.commit);
  const names = ["a", "b", "c", "d", "e", "f"];
  const id = await submit(dir, names, "2");
  const waiting = fleetCommand(dir, ["job", "wait", id, "--timeout", "2m"]);
  await until("a capture under way on each box", () => workers.every((w) => w.asked.length === 1));

  versions.switchTo(versions.two.folder);
  first.child.kill("SIGTERM");
  assert.equal(await first.exited, 0, first.log());
  assert.equal(stateOf(dir, id).state, "running", "the job is left for the new version");
  assert.equal(recordsOf(dir, id).length, 2, "the captures under way ended and were kept");
  assert.equal(workers.flatMap((w) => w.asked).length, 2, "and no new one was sent");
  assert.equal(waiting.child.exitCode, null, "the wait is still under way");

  await startServiceProcess(dir, workers, { program: versions.program, env: SHORT_LEASE });
  assert.equal(beat(dir).commit, versions.two.commit);
  assert.equal(beat(dir).drains, true, "it says it drains, so the next move does not wait for a gap");
  const waited = await waiting.done;
  assert.equal(waited.code, 0, waited.stderr);
  assert.equal(stateOf(dir, id).state, "done");
  assert.deepEqual(askedFor(workers), urls(names), "each page was captured exactly once");
  assert.equal(recordsOf(dir, id).length, names.length, "one record per page");
});

test("the boxes stay booked through a drain that outlasts the lease's grace, and a job submitted during it is run by the new version", async () => {
  const workers = await fleetOf(1, { durationMs: 5000 });
  const dir = storeDir();
  const versions = versionFolders();
  const first = await startServiceProcess(dir, workers, { program: versions.program, env: SHORT_LEASE });
  const id = book(dir, ["a", "b"], ["a11y-worker-2"]);
  await until("the capture under way", () => workers[0]!.asked.length === 1);

  first.child.kill("SIGTERM");
  await until("the drain", () => first.log().includes("stopping"));
  const drainingSince = Date.now();
  const later = book(dir, ["c"], ["a11y-worker-2"]);
  await until("the grace to have passed", () => Date.now() - drainingSince > 2_500);
  assert.equal(first.child.exitCode, null, "still draining");
  const freeze = ledger(dir).tryTake({ id: "freeze", holder: "freeze", kind: "maintain", label: "freeze", boxes: ["a11y-worker-2"], ttlMs: 1_000 });
  assert.equal(freeze.taken, false, "nothing else is given the box");
  assert.equal(await first.exited, 0, first.log());

  versions.switchTo(versions.two.folder);
  await startServiceProcess(dir, workers, { program: versions.program, env: SHORT_LEASE });
  for (const job of [id, later]) assert.equal((await fleet(dir, ["job", "wait", job, "--timeout", "2m"])).code, 0, job);
  assert.deepEqual(askedFor(workers), urls(["a", "b", "c"]));
});

test("a job that still waits for a box keeps its place in the queue through the move, takes the box when it is free and captures each page once", async () => {
  const workers = await fleetOf(2, { durationMs: 2500 });
  const dir = storeDir();
  const versions = versionFolders();
  const first = await startServiceProcess(dir, workers, { program: versions.program, env: SHORT_LEASE });
  const holder = book(dir, ["h1", "h2"], ["a11y-worker-3"]);
  await until("the holder on its box", () => workers[1]!.asked.length === 1);
  const names = ["a", "b", "c", "d", "e", "f"];
  const id = book(dir, names, ["a11y-worker-2", "a11y-worker-3"]);
  await until("the second job on the free box", () => workers[0]!.asked.length === 1);
  assert.deepEqual(stateOf(dir, id).awaiting?.boxes, ["a11y-worker-3"]);

  first.child.kill("SIGTERM");
  await until("the drain", () => first.log().includes("stopping"));
  const drainingSince = Date.now();
  await until("the grace to have passed", () => Date.now() - drainingSince > 1_800);
  assert.ok(ledger(dir).queued().some((entry) => entry.id === id), "its place in the queue is kept");
  assert.equal(await first.exited, 0, first.log());

  versions.switchTo(versions.two.folder);
  await startServiceProcess(dir, workers, { program: versions.program, env: SHORT_LEASE });
  for (const job of [holder, id]) assert.equal((await fleet(dir, ["job", "wait", job, "--timeout", "2m"])).code, 0, job);
  assert.deepEqual(stateOf(dir, id).boxes, ["a11y-worker-2", "a11y-worker-3"]);
  assert.deepEqual(askedFor(workers), urls([...names, "h1", "h2"]), "each page of both jobs exactly once");
  assert.equal(recordsOf(dir, id).length, names.length);
});

test("the service is up, and can be stopped, while its first look at the jobs is still waking boxes", async () => {
  const dir = storeDir();
  const jobs = store(dir);
  jobs.writeRequest({ version: 1, id: "fj-20261227T100000Z-000001", label: "x", pages: ["p"], boxes: { kind: "count", count: 1 }, passes: 1, body: {}, freeze: null, submittedBy: "x", submittedAt: "2026-12-27T10:00:00.000Z" });
  let waking = false;
  // Held until the end of the test: a wake that never ends would keep its renewal timer, and the test's process, alive.
  let woke = (): void => {};
  const starting = startService({
    storeDir: dir, commit: "x", log: () => {},
    deps: (given, log) => ({
      store: given, log, claims: ledgerClaims(ledger(dir)), pins: () => ({ pins: {} }), capture: async () => ({ status: 200 }), health: async () => null,
      boxes: { ...staticResolver([]), choose: () => { waking = true; return new Promise((resolve) => { woke = () => resolve({ refusal: "none woke" }); }); } },
    }),
  });
  const service = await Promise.race([starting, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000))]);
  assert.ok(service, "a stop signal is taken once it has started, and it has not");
  await until("the first look", () => waking);
  await service.stop();
  woke();
});

/** The new version's own `--check`, as the install play runs it, on the version folder itself. */
const check = (folder: string, dir: string) => spawnSync(process.execPath, ["--import", TSX, join(folder, "src/fleet-jobs/service.ts"), "--check"],
  { encoding: "utf8", env: { ...process.env, A11Y_FLEET_JOBS_DIR: dir }, timeout: 60_000 });
const everyFile = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();

test("`--check` passes a store this version reads, names an unfinished job it cannot, and writes nothing either way", () => {
  const dir = storeDir();
  const jobs = store(dir);
  const versions = versionFolders();
  const [running, ended, newer] = ["fj-20261227T100000Z-000001", "fj-20261227T100000Z-000002", "fj-20261227T100000Z-000003"];
  const request = (id: string, version: number) => jobs.writeRequest({ version: version as 1, id, label: "x", pages: ["p"], boxes: { kind: "count", count: 1 }, passes: 1, body: {}, freeze: null, submittedBy: "x", submittedAt: "2026-12-27T10:00:00.000Z" });
  request(running, 1);
  // A job that has ended is read by nothing again, whatever wrote it.
  request(ended, 99);
  writeFileSync(join(jobs.jobDir(ended), "state.json"), JSON.stringify({ version: 99, state: "done" }));
  const passed = check(versions.one.folder, dir);
  assert.equal(passed.status, 0, passed.stderr);

  request(newer, 99);
  const before = everyFile(dir);
  const refused = check(versions.one.folder, dir);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, new RegExp(`${newer}: request\\.json is store version 99`));
  assert.doesNotMatch(refused.stderr, new RegExp(`${running}|${ended}`));
  assert.deepEqual(everyFile(dir), before, "no heartbeat, no lease, no state");
});

test("`--check` on a host with no store yet passes and makes none", () => {
  const dir = join(storeDir(), "none");
  assert.equal(check(versionFolders().one.folder, dir).status, 0);
  assert.ok(!existsSync(dir));
});
