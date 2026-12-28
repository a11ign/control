/** THE JOB SERVICE MOVES BY VERSION FOLDERS (A11-1068): the moves that succeed. The host is `fleet-jobs-install-play.fixture.ts`. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, lstatSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onHost, playsThrough, skip } from "./fleet-jobs-install-play.fixture.ts";

test("the first run turns the checkout into a link, restarts the service once, and a second run changes and restarts nothing", { skip }, () => onHost((host) => {
  const old = host.oldCheckout();
  const next = host.commit({ "other.txt": "x" });
  host.saysItRuns(old);
  const first = host.play();
  assert.equal(first.status, 0, first.output);
  assert.ok(lstatSync(host.link).isSymbolicLink());
  assert.equal(readlinkSync(host.link), host.folder(next));
  assert.deepEqual(host.folders(), [`before-${old}`, next].sort());
  assert.deepEqual([host.systemctl("restart"), host.systemctl("stop"), host.beat().commit], [1, 0, next]);
  assert.match(host.unit(), /^ExecStart=.*\/root\/fleet-jobs\/src\/fleet-jobs\/service\.ts$/m);
  const second = host.play();
  assert.equal(second.status, 0, second.output);
  assert.equal(host.systemctl("restart"), 1, "what runs is what the link names");
}));

test("a first move restarts the service even when the commit it says it runs is the one put in place", { skip }, () => onHost((host) => {
  const old = host.oldCheckout();
  host.saysItRuns(old);
  // Installed and unchanged too, so that only the move asks for the restart.
  host.unitIsInstalled();
  const run = host.play();
  assert.equal(run.status, 0, run.output);
  assert.equal(host.systemctl("restart"), 1, "it runs from the folder that was renamed");
}));

test("the play started from inside the checkout, as the updater starts it, makes the first move", { skip }, () => onHost((host) => {
  host.oldCheckout();
  const next = host.commit({ "other.txt": "x" });
  const staging = join(host.link, ".git/a11y-follow-staging");
  cpSync(join(host.origin, "ansible"), join(staging, "ansible"), { recursive: true });
  const run = host.play(join(staging, "ansible"));
  assert.equal(run.status, 0, run.output);
  assert.equal(readlinkSync(host.link), host.folder(next));
  assert.equal(host.beat().commit, next);
}));

test("a play that was cut short after the switch restarts the service on its next run", { skip }, () => onHost((host) => {
  playsThrough(host);
  const old = host.beat().commit;
  const next = host.commit({ "other.txt": "x" });
  playsThrough(host);
  host.saysItRuns(old);
  const run = host.play();
  assert.equal(run.status, 0, run.output);
  assert.deepEqual([host.systemctl("restart"), host.beat().commit], [3, next]);
}));

test("a version that came up leaves nothing written down to go back to", { skip }, () => onHost((host) => {
  playsThrough(host);
  host.commit({ "other.txt": "x" });
  playsThrough(host);
  assert.ok(!existsSync(join(host.versions, "unproven")));
}));

test("a service that says it drains is moved while a job runs", { skip }, () => onHost((host) => {
  playsThrough(host);
  const next = host.commit({ "other.txt": "x" });
  writeFileSync(join(host.store, "service.json"), JSON.stringify({ commit: host.beat().commit, startedAt: "2026-01-01T00:00:00.000Z", heartbeatAt: new Date().toISOString(), drains: true }));
  host.runningJob();
  playsThrough(host);
  assert.equal(host.beat().commit, next);
}));

test("a service that is not running is moved whatever the store holds: there is nothing to stop", { skip }, () => onHost((host) => {
  host.oldCheckout();
  host.runningJob();
  writeFileSync(host.at("substate"), "dead\n");
  playsThrough(host);
}));

test("a service that is not running is started though the version did not move", { skip }, () => onHost((host) => {
  playsThrough(host);
  writeFileSync(host.at("substate"), "dead\n");
  const run = host.play();
  assert.equal(run.status, 0, run.output);
  assert.equal(host.systemctl("restart"), 2);
}));
