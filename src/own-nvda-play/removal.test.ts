/**
 * OUR NVDA COMES OFF AGAIN (A11-814, step 7): the removals in which no file stays held. The play and its fake boxes: `fleet.fixture.ts`.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ABSENT, BUILD, endedBy, installedFiles, mustRun, ONE_BOX, playTest, runFromInstall, withHeldFile } from "./fleet.fixture.ts";

playTest("an NVDA the idle worker still runs from our folder is ended, and the worker restarted, before the files move", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  assert.equal(fleet.workerStarts(), 0, "nothing was running, so the worker was left alone");
  const cases = [{ args: [], staysInstalled: true }, { args: ["-e", "own_nvda_state=absent"], staysInstalled: false }];
  for (const [index, { args, staysInstalled }] of cases.entries()) {
    const running = await runFromInstall(fleet.installed);
    try {
      const result = await fleet.run(...ONE_BOX, ...args);
      assert.equal(result.status, 0, result.output);
      assert.equal(await endedBy(running, result.output), "SIGKILL", `the play ended it\n${result.output}`);
      assert.equal(fleet.workerStarts(), index + 1, `the worker was restarted once\n${result.output}`);
      assert.equal(existsSync(join(fleet.installed, "nvda.exe")), staysInstalled, result.output);
    } finally {
      running.kill();
    }
  }
});

playTest("a process that exits after it was listed does not fail the removal", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const staying = await runFromInstall(fleet.installed);
  const leaving = await runFromInstall(fleet.installed, "leaving");
  try {
    fleet.exitsBeforeStop(leaving.pid as number);
    const result = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
    assert.equal(result.status, 0, result.output);
    assert.equal(fleet.stillToExit(), false, `the named process was ended between the listing and the stop\n${result.output}`);
    assert.equal(await endedBy(staying, result.output), "SIGKILL", `the other process was ended\n${result.output}`);
    assert.equal(fleet.workerStarts(), 1, `the worker was restarted once\n${result.output}`);
    assert.equal(existsSync(fleet.installed), false, result.output);
  } finally {
    staying.kill();
    leaving.kill();
  }
});

playTest("a file that is let go within the wait needs no reboot", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  await withHeldFile(fleet, async (holder) => {
    fleet.letsGoSoon(holder.pid as number);
    const removed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.equal(removed.status, 0, removed.output);
    assert.equal(await endedBy(holder, removed.output), "SIGTERM", `it was held when the play looked\n${removed.output}`);
    assert.equal(fleet.reboots().length, 0, removed.output);
    assert.equal(existsSync(fleet.installed), false, removed.output);
  });
});

playTest("a read-only file is not taken for a held one", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  chmodSync(join(fleet.installed, "library.zip"), 0o444);
  const removed = await fleet.run(...ONE_BOX, ...ABSENT);
  assert.equal(removed.status, 0, removed.output);
  assert.equal(fleet.reboots().length, 0, removed.output);
  assert.equal(existsSync(fleet.installed), false, removed.output);
});

playTest("a look for held files that fails deletes nothing, and the worker whose NVDA was ended is restarted", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const running = await runFromInstall(fleet.installed);
  try {
    fleet.failTheLook();
    const failed = await fleet.run(...ONE_BOX, ...ABSENT);
    assert.notEqual(failed.status, 0, failed.output);
    assert.match(failed.output, /the look for held files failed/, failed.output);
    assert.equal(await endedBy(running, failed.output), "SIGKILL", failed.output);
    assert.equal(fleet.workerStarts(), 1, failed.output);
    assert.deepEqual(installedFiles(fleet.installed), BUILD, failed.output);
  } finally {
    running.kill();
  }
});
