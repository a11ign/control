/**
 * A HELD FILE OF OUR NVDA (A11-1022): one reboot, and a failure that names what is still held. The play and its fake boxes: `fleet.fixture.ts`.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ABSENT, BUILD, endedBy, holdFile, installedFiles, mustRun, ONE_BOX, playTest, runFromInstall, withHeldFile } from "./fleet.fixture.ts";

playTest("a file held by a process that does not run from the install is freed with one reboot, and everything is removed", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  assert.equal(fleet.reboots().length, 0, "nothing held, no reboot");
  await withHeldFile(fleet, async (holder) => {
    fleet.rebootEnds(holder.pid as number);
    // The first check of the play, the second before the reboot, then a worker that is not serving yet.
    fleet.healthAnswers({}, {}, { status: 503 });
    const before = fleet.askedAt.length;
    const removed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.equal(removed.status, 0, removed.output);
    assert.equal(fleet.reboots().length, 1, removed.output);
    assert.deepEqual(fleet.reboots()[0].slice(2), [600, 15], `verify-code.yml's timings\n${removed.output}`);
    assert.equal(fleet.askedAt.length - before, 4, `it asked until /health answered 200\n${removed.output}`);
    assert.match(removed.output, new RegExp(`1 path\\(s\\) of \\S+ are held: \\S+library\\.zip \\(held by python[\\d.]* \\(PID ${holder.pid}\\)\\)\\.`), removed.output);
    assert.equal(fleet.workerStarts(), 0, `the reboot replaces the restart\n${removed.output}`);
    assert.equal(existsSync(fleet.installed), false, removed.output);
  });
}, { staysHeld: true });

playTest("a damaged install with a held file is replaced after a reboot, which replaces the restart of the worker", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  writeFileSync(join(fleet.installed, "nvda.exe"), "damaged");
  const running = await runFromInstall(fleet.installed);
  try {
    await withHeldFile(fleet, async (holder) => {
      fleet.rebootEnds(holder.pid as number);
      const repaired = await fleet.run(...ONE_BOX);
      assert.equal(repaired.status, 0, repaired.output);
      assert.equal(await endedBy(running, repaired.output), "SIGKILL", `ours was ended\n${repaired.output}`);
      assert.equal(fleet.reboots().length, 1, repaired.output);
      assert.equal(fleet.workerStarts(), 0, `the reboot replaces the restart\n${repaired.output}`);
      assert.deepEqual(installedFiles(fleet.installed), BUILD, repaired.output);
    });
  } finally {
    running.kill();
  }
}, { staysHeld: true });

playTest("a file still held after the reboot fails the play, names the file, and deletes nothing", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const running = await runFromInstall(fleet.installed);
  await withHeldFile(fleet, async () => {
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    assert.match(failed.output, /still held after a reboot: \S+library\.zip \(held by python.*Nothing was deleted/, failed.output);
    assert.equal(fleet.reboots().length, 1, failed.output);
    assert.equal(await endedBy(running, failed.output), "SIGKILL", failed.output);
    assert.equal(fleet.workerStarts(), 0, `the reboot restarted the worker\n${failed.output}`);
    assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
  }).finally(() => running.kill());
}, { staysHeld: true });

playTest("a holder that shows no module of the install is said to be unidentified, and changes nothing else", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const holder = await holdFile(join(fleet.installed, "library.zip"), { listedAsModule: false });
  try {
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    assert.match(failed.output, /1 path\(s\) are still held after a reboot: \S+library\.zip \(holder not identified\)\. Nothing was deleted/, failed.output);
    assert.equal(fleet.reboots().length, 1, failed.output);
    assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
  } finally {
    holder.kill("SIGKILL");
  }
}, { staysHeld: true });

playTest("a folder that cannot be moved while no file is held is freed with a reboot, and failed if it stays so", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  // Windows refuses to rename a folder a process works in; Linux does not, so the folder above is closed to renames instead.
  const above = dirname(fleet.installed);
  chmodSync(above, 0o555);
  try {
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    assert.match(failed.output, /1 path\(s\) are still held after a reboot: \S+own-nvda \(holder not identified\)\. Nothing was deleted/, failed.output);
    assert.equal(fleet.reboots().length, 1, failed.output);
    assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
  } finally {
    chmodSync(above, 0o755);
  }
}, { staysHeld: true });

playTest("a failure names every held file, past the five the log lists, each with its own holder", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const unseen = ["extra-1", "extra-2", "extra-3", "extra-4", "extra-5"];
  for (const name of unseen) writeFileSync(join(fleet.installed, name), name);
  const holders = [await holdFile(join(fleet.installed, "library.zip"))];
  try {
    for (const name of unseen) holders.push(await holdFile(join(fleet.installed, name), { listedAsModule: false }));
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    const [, named] = /6 path\(s\) are still held after a reboot: (.*)\. Nothing was deleted/.exec(failed.output) ?? [];
    assert.match(named, new RegExp(`library\\.zip \\(held by python[\\d.]* \\(PID ${holders[0].pid}\\)\\)`), failed.output);
    for (const name of unseen) assert.ok(named.includes(`${name} (holder not identified)`), `${name}\n${failed.output}`);
    const [, logged] = /6 path\(s\) of \S+ are held: (.*)/.exec(failed.output) ?? [];
    assert.equal(logged.match(/\((held by|holder not identified)/g)?.length, 5, failed.output);
  } finally {
    for (const holder of holders) holder.kill("SIGKILL");
  }
}, { staysHeld: true });

playTest("a file that may not be opened at all counts as held", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  chmodSync(join(fleet.installed, "library.zip"), 0o000);
  const failed = await fleet.run(...ONE_BOX, ...ABSENT);
  chmodSync(join(fleet.installed, "library.zip"), 0o644);
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /still held after a reboot: \S+library\.zip \(holder not identified\)\./, failed.output);
  assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
}, { staysHeld: true });
