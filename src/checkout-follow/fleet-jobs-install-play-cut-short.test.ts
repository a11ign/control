/** THE JOB SERVICE MOVES BY VERSION FOLDERS (A11-1068): plays cut short at the switch. The host is `fleet-jobs-install-play.fixture.ts`. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHost, onHost, playsThrough, skip } from "./fleet-jobs-install-play.fixture.ts";

test("a rerun after a play that was cut short at the switch still goes back to the version that had come up", { skip }, () => onHost((host) => {
  playsThrough(host);
  const [old, commit] = [readlinkSync(host.link), host.beat().commit];
  const next = host.commit({ "other.txt": "x" });
  // As the killed run left it: the version built, written down and linked, and the service still the old one.
  playsThrough(host);
  writeFileSync(join(host.versions, "unproven"), `${old}\n`);
  host.saysItRuns(commit);
  host.dies(next);
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.equal(readlinkSync(host.link), old, run.output);
  assert.equal(host.beat().commit, commit);
  assert.ok(!existsSync(join(host.versions, "unproven")));
}));

const FROM = [["a version folder", (host: ReturnType<typeof makeHost>) => { playsThrough(host); return host.commit({ "other.txt": "x" }); }],
  ["the checkout that was there", (host: ReturnType<typeof makeHost>) => { host.oldCheckout(); return host.commit({ "other.txt": "x" }); }]] as const;

for (const [from, start] of FROM) {
  for (const where of ["before", "after"] as const) {
    test(`a play killed just ${where} it moves the link from ${from} still goes back to a service that starts`, { skip }, () => onHost((host) => {
      const next = start(host);
      const before = host.git(host.link, "rev-parse", "HEAD");
      host.saysItRuns(before);
      host.cut(where);
      assert.notEqual(host.play().status, 0);
      assert.equal(host.git(host.link, "rev-parse", "HEAD"), where === "after" ? next : before);
      host.dies(next);
      const run = host.play();
      assert.notEqual(run.status, 0);
      assert.equal(host.git(host.link, "rev-parse", "HEAD"), before, run.output);
      assert.equal(host.beat().commit, before);
    }));
  }
}

test("a newer commit after a play that was cut short still goes back to the last version that came up, not to the unproven one", { skip }, () => onHost((host) => {
  playsThrough(host);
  const before = host.beat().commit;
  host.commit({ "other.txt": "x" });
  host.cut("after");
  assert.notEqual(host.play().status, 0);
  host.dies(host.commit({ "other.txt": "y" }));
  const run = host.play();
  assert.notEqual(run.status, 0);
  assert.equal(host.git(host.link, "rev-parse", "HEAD"), before, run.output);
}));
