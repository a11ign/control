/**
 * A HELD FILE ON A BUSY WORKER OR ON TWO BOXES (A11-1022): who is rebooted, and whose worker is restarted. The play and its fake boxes: `fleet.fixture.ts`.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { ABSENT, BUILD, endedBy, installedFiles, mustRun, ONE_BOX, playTest, runFromInstall, said, TWO_BOXES, withHeldFile, withTwoHeldBoxes } from "./fleet.fixture.ts";

playTest("a worker that became busy after the first check, or that does not answer, is not rebooted", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  await withHeldFile(fleet, async () => {
    for (const second of [{ busy: true }, { status: 500 }]) {
      fleet.healthAnswers({}, second);
      const refused = await fleet.run(...ONE_BOX, ...ABSENT);
      assert.notEqual(refused.status, 0, `${JSON.stringify(second)}\n${refused.output}`);
      assert.match(refused.output, /box-a is busy, or does not answer \/health\. It was not rebooted, and nothing was deleted/, refused.output);
      assert.equal(fleet.reboots().length, 0, `${JSON.stringify(second)}\n${refused.output}`);
      assert.equal(fleet.workerStarts(), 0, `nothing of ours was ended, so there is no worker to restart\n${refused.output}`);
      assert.deepEqual(installedFiles(fleet.installed), BUILD, refused.output);
    }
  });
}, { staysHeld: true });

playTest("two boxes that hold a file are rebooted one at a time, each asked whether it is busy right before its own reboot", async (fleet) => {
  await withTwoHeldBoxes(fleet, async (holders) => {
    fleet.rebootEnds(...holders);
    const before = fleet.askedAt.length;
    const removed = await fleet.run(...TWO_BOXES, ...ABSENT);
    assert.equal(removed.status, 0, removed.output);
    const [first, second, ...more] = fleet.reboots();
    assert.deepEqual(more, [], removed.output);
    assert.ok(second[0] >= first[1], `the second reboot began at ${second[0]}, before the first ended at ${first[1]}\n${removed.output}`);
    // Two first checks, then for each box in turn one before its reboot and one after.
    const asked = fleet.askedAt.slice(before);
    assert.equal(asked.length, 6, removed.output);
    assert.ok(asked[4] >= first[1], `the second box was asked after the first had rebooted\n${removed.output}`);
    for (const name of ["a", "b"]) assert.equal(existsSync(fleet.installedOn(name)), false, `${name}\n${removed.output}`);
  });
}, { boxes: 3, staysHeld: true });

playTest("a box that fails before its reboot stops the others, and every worker whose NVDA was ended is restarted", async (fleet) => {
  await withTwoHeldBoxes(fleet, async (_holders, running) => {
    fleet.healthAnswers({}, {}, { busy: true });
    const failed = await fleet.run(...TWO_BOXES, ...ABSENT);
    // The reason first: a play that stopped earlier also fails, and ends nothing.
    assert.match(said(failed.output), /box-[ab] is busy, or does not answer \/health\. It was not rebooted, and nothing was deleted/, failed.output);
    assert.notEqual(failed.status, 0, failed.output);
    assert.deepEqual(await Promise.all(running.map((nvda) => endedBy(nvda, failed.output))), ["SIGKILL", "SIGKILL"], failed.output);
    assert.equal(fleet.reboots().length, 0, failed.output);
    assert.equal(fleet.workerStarts(), 2, failed.output);
  });
}, { boxes: 3, staysHeld: true });

playTest("a box with nothing held, already restarted, is not restarted again when another box fails", async (fleet) => {
  await mustRun(fleet, ...TWO_BOXES);
  const running = await Promise.all(["a", "b"].map((name) => runFromInstall(fleet.installedOn(name))));
  try {
    await withHeldFile(fleet, async () => {
      // Two first checks, the wait after box-b's restart, then box-a's check before its reboot.
      fleet.healthAnswers({}, {}, {}, { busy: true });
      const failed = await fleet.run(...TWO_BOXES, ...ABSENT);
      assert.match(failed.output, /box-a is busy, or does not answer/, failed.output);
      // box-b once, when it was found free, and box-a once, after its refusal.
      assert.equal(fleet.workerStarts(), 2, failed.output);
    });
  } finally {
    for (const nvda of running) nvda.kill();
  }
}, { boxes: 3 });

playTest("a worker that is still busy after the refusal is not restarted either", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const running = await runFromInstall(fleet.installed);
  try {
    await withHeldFile(fleet, async () => {
      fleet.healthAnswers({}, { busy: true }, { busy: true });
      const refused = await fleet.run(...ONE_BOX, ...ABSENT);
      assert.match(said(refused.output), /box-a is busy, or does not answer \/health\. It was not rebooted, and nothing was deleted/, refused.output);
      assert.notEqual(refused.status, 0, refused.output);
      assert.equal(await endedBy(running, refused.output), "SIGKILL", refused.output);
      assert.equal(fleet.workerStarts(), 0, refused.output);
    });
  } finally {
    running.kill();
  }
}, { staysHeld: true });
