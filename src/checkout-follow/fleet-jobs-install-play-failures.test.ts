/** THE JOB SERVICE MOVES BY VERSION FOLDERS (A11-1068): the versions that are refused or do not come up. The host is `fleet-jobs-install-play.fixture.ts`. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHost, onHost, playsThrough, skip, UNIT } from "./fleet-jobs-install-play.fixture.ts";

test("a checkout that is not control's is refused and left where it is", { skip }, () => onHost((host) => {
  host.oldCheckout();
  host.git(host.link, "remote", "set-url", "origin", "https://example.com/other.git");
  assert.notEqual(host.play().status, 0);
  assert.ok(!lstatSync(host.link).isSymbolicLink());
  assert.ok(!existsSync(host.versions));
  assert.equal(host.systemctl("restart"), 0);
}));

/** A host with the service on a version, and what must still be so after a move that was refused. */
function running(host: ReturnType<typeof makeHost>) {
  playsThrough(host);
  const [old, folders, commit] = [readlinkSync(host.link), host.folders(), host.beat().commit];
  return {
    commit,
    untouched: (output: string) => {
      assert.deepEqual([readlinkSync(host.link), host.folders(), host.beat().commit], [old, folders, commit], output);
      assert.equal(host.systemctl("restart"), 1, "nothing was restarted");
    },
  };
}

test("a failed install leaves the old version in use and restarts nothing (A11-1068 Done-when 3)", { skip }, () => onHost((host) => {
  const before = running(host);
  host.commit({ "other.txt": "x" });
  host.failInstall();
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /could not be built/);
  before.untouched(run.output);
}));

test("a version that cannot read an unfinished job never replaces the one that can", { skip }, () => onHost((host) => {
  const before = running(host);
  const id = "fj-20261227T100000Z-000001";
  mkdirSync(join(host.store, id));
  writeFileSync(join(host.store, id, "request.json"), JSON.stringify({ version: 99, id }));
  host.commit({ "other.txt": "x" });
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /was not put in place/);
  assert.match(run.output, new RegExp(`${id}: request\\.json is store version 99`));
  before.untouched(run.output);
}));

test("a version whose service has no --check is refused and never run: it would start as a second writer", { skip }, () => onHost((host) => {
  const before = running(host);
  const started = host.at("started-anyway");
  host.commit({ "src/fleet-jobs/service.ts": `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(started)}, "");\n` });
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /has no --check/);
  assert.ok(!existsSync(started));
  before.untouched(run.output);
}));

test("a version that gives no heartbeat is switched back from, unit file and all, and the old one restarted (A11-1068 Done-when 3)", { skip }, () => onHost((host) => {
  const before = running(host);
  const [old, unit] = [readlinkSync(host.link), host.unit()];
  const next = host.commit({ [`ansible/files/${UNIT}`]: `${unit}# a unit the service cannot start under\n` });
  host.dies(next);
  const run = host.play(undefined);
  assert.notEqual(run.status, 0);
  assert.equal(readlinkSync(host.link), old);
  assert.equal(host.beat().commit, before.commit);
  assert.equal(host.unit(), unit);
  assert.deepEqual([host.systemctl("restart"), host.systemctl("reset-failed")], [3, 1]);
  assert.match(run.output, new RegExp(`did not come up on ${next}[\\s\\S]*switched back to ${before.commit}`));
}));

test("on the first move, a version that gives no heartbeat goes back to the checkout that was there", { skip }, () => onHost((host) => {
  const old = host.oldCheckout();
  const next = host.commit({ "other.txt": "x" });
  host.dies(next);
  assert.notEqual(host.play().status, 0);
  assert.equal(readlinkSync(host.link), host.folder(`before-${old}`));
  assert.equal(host.beat().commit, old);
}));

test("with no version before it, a service that does not come up is said to have none to go back to", { skip }, () => onHost((host) => {
  host.dies(host.git(host.origin, "rev-parse", "HEAD"));
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /there is no version before it to go back to/);
  assert.equal(host.systemctl("restart"), 1);
}));

test("a service whose loop has stopped beating fails the read-back", { skip }, () => onHost((host) => {
  playsThrough(host);
  writeFileSync(join(host.store, "service.json"), JSON.stringify({ commit: host.beat().commit, startedAt: "2026-01-01T00:00:00.000Z", heartbeatAt: new Date(Date.now() - 120_000).toISOString() }));
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /heartbeat in \S+ is older than 30 s/);
}));

test("a service that does not say it drains is not moved while a job runs, and nothing is touched", { skip }, () => onHost((host) => {
  const old = host.oldCheckout();
  host.saysItRuns(old);
  host.runningJob();
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.match(run.output, /was not put in place.*does not say it keeps its boxes booked.*fj-20261227T100000Z-000005/s);
  assert.equal(host.systemctl("restart"), 0);
  assert.ok(!lstatSync(host.link).isSymbolicLink(), "the checkout is still there");
  assert.equal(host.git(host.link, "rev-parse", "HEAD"), old);
}));

test("a record whose link never moved does no harm: it is written over", { skip }, () => onHost((host) => {
  playsThrough(host);
  const [old, before] = [readlinkSync(host.link), host.beat().commit];
  writeFileSync(join(host.versions, "unproven"), `${host.folder("never-built")}\n`);
  host.dies(host.commit({ "other.txt": "x" }));
  assert.notEqual(host.play().status, 0);
  assert.equal(readlinkSync(host.link), old);
  assert.equal(host.beat().commit, before);
}));
