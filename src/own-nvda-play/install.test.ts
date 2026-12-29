/**
 * OUR NVDA GOES ON NAMED BOXES, WHOLE AND HASH-CHECKED (A11-814, step 7): what is refused, what is installed, and the helpers the
 * other files of this folder lean on. The play and its fake boxes: `fleet.fixture.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OLDER_BUILD, RELEASE, RIGHT_BUILD } from "../fake-own-nvda-release.ts";
import { ADDON_FILE, ADDON_MANIFEST, BOTH_NAMES, BUILD, endedBy, fakeBuild, holdFile, idleNode, journal, journalCaughtUp, mustRun, ONE_BOX, PIN, playable, playTest, quietPowershell, said, sha256Of, SKIP, TWO_BOXES } from "./fleet.fixture.ts";

test("the pin names one run's artifact and both hashes", () => {
  assert.match(PIN.archiveSha256, /^[0-9a-f]{64}$/);
  assert.match(PIN.fileListSha256, /^[0-9a-f]{64}$/);
  assert.match(PIN.commit, /^[0-9a-f]{40}$/);
  assert.ok(Number.isInteger(PIN.runId));
  assert.equal(PIN.repository, "a11ign/nvda-speech-stream");
});

playTest("the whole fleet and a host that is no worker are refused, and nothing is installed", async (fleet) => {
  for (const args of [[], ["--limit", "a11y_workers"], ["--limit", "box-a,box-b"], ["--limit", "plane"], ["--limit", "box-a,plane"], [...ONE_BOX, "-e", "own_nvda_state=gone"]]) {
    const refused = await fleet.run(...args);
    assert.notEqual(refused.status, 0, `${JSON.stringify(args)}\n${refused.output}`);
    assert.match(refused.output, /needs `--limit=<some workers, not all>`/, `${JSON.stringify(args)}\n${refused.output}`);
    assert.equal(existsSync(fleet.installed), false, `${JSON.stringify(args)}\n${refused.output}`);
  }
});

playTest("a box that is mid-capture is refused", async (fleet) => {
  const refused = await fleet.run(...ONE_BOX);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /Refuse a worker that is mid-capture/, refused.output);
  assert.equal(existsSync(fleet.installed), false, refused.output);
}, { busy: true });

playTest("an archive or file list that is missing or not the pinned one is refused, with the command that fetches it", async (fleet) => {
  for (const file of [fleet.build.archive, fleet.build.list]) {
    const pinned = readFileSync(file);
    writeFileSync(file, "another build");
    const changed = await fleet.run(...ONE_BOX);
    assert.notEqual(changed.status, 0, `${file}\n${changed.output}`);
    assert.match(changed.output, new RegExp(`pnpm run fleet:own-nvda -- .* --own-nvda-run=${PIN.runId}`), `${file}\n${changed.output}`);
    rmSync(file);
    const absent = await fleet.run(...ONE_BOX);
    assert.notEqual(absent.status, 0, `${file} absent\n${absent.output}`);
    assert.match(absent.output, /does not hold the pinned build/, `${file} absent\n${absent.output}`);
    assert.equal(existsSync(fleet.profile + "/a11ign"), false, `nothing was written to the box\n${absent.output}`);
    writeFileSync(file, pinned);
  }
});

playTest("it installs the build whole, changes nothing the second time, repairs a damaged install, and removes all of it", async (fleet) => {
  const home = join(fleet.profile, "a11ign");

  const first = await fleet.run(...ONE_BOX);
  assert.equal(first.status, 0, first.output);
  for (const [name, text] of Object.entries(BUILD)) assert.equal(readFileSync(join(fleet.installed, name), "utf8"), text, `${name}\n${first.output}`);
  assert.equal(existsSync(join(home, "own-nvda.zip")), false, `the archive is not left on the box\n${first.output}`);

  const again = await fleet.run(...ONE_BOX);
  assert.equal(again.status, 0, again.output);
  assert.match(again.output, /box-a +: ok=\d+ +changed=0 /, again.output);
  assert.match(again.output, /and already was/, again.output);

  writeFileSync(join(fleet.installed, "library.zip"), "gutted");
  writeFileSync(join(fleet.installed, "stray.log"), "not ours");
  rmSync(join(fleet.installed, "nvda.exe"));
  const repaired = await fleet.run(...ONE_BOX);
  assert.equal(repaired.status, 0, repaired.output);
  assert.equal(readFileSync(join(fleet.installed, "library.zip"), "utf8"), BUILD["library.zip"], repaired.output);
  assert.equal(existsSync(join(fleet.installed, "nvda.exe")), true, repaired.output);
  assert.equal(existsSync(join(fleet.installed, "stray.log")), false, repaired.output);

  mkdirSync(join(home, "own-nvda-state"));
  const removed = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
  assert.equal(removed.status, 0, removed.output);
  for (const name of ["own-nvda", "own-nvda.held-probe", "own-nvda-state", "own-nvda.files.sha256"]) assert.equal(existsSync(join(home, name)), false, `${name}\n${removed.output}`);
  const gone = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
  assert.match(gone.output, /box-a +: ok=\d+ +changed=0 /, gone.output);
});

playTest("an archive that arrives on the box changed is never unpacked", async (fleet) => {
  fleet.damageCopies();
  const refused = await fleet.run(...ONE_BOX);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /the archive on this box has sha256 [0-9A-F]{64}, not [0-9a-f]{64}; nothing was unpacked/, refused.output);
  assert.equal(existsSync(fleet.installed), false, refused.output);
});

playTest("an archive that does not hold what the file list says never takes the place of the install", async (fleet) => {
  await mustRun(fleet, ...ONE_BOX);
  const list = readFileSync(fleet.build.list, "utf8");
  fakeBuild(fleet.fetched, { ...BUILD, "library.zip": "other modules\n" });
  writeFileSync(fleet.build.list, list);
  writeFileSync(join(fleet.installed, "nvda.exe"), "damaged, so that the play unpacks again");
  fleet.pin();
  const refused = await fleet.run(...ONE_BOX);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /the unpacked archive is not the build: changed: library\.zip/, refused.output);
  assert.equal(readFileSync(join(fleet.installed, "library.zip"), "utf8"), BUILD["library.zip"], refused.output);
});

test("the PowerShell of a play writes no errors or warnings of its own to the journal", async (t) => {
  if (!playable) return t.skip(SKIP);
  const home = mkdtempSync(join(tmpdir(), "own-nvda-quiet-"));
  try {
    // As on GitHub's runner, which points `pwsh` at its own user's config.
    const runners = { ...process.env, XDG_CONFIG_HOME: join(home, "the-runners-own") };
    const shell = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.IO.Compression.FileSystem; $PID"],
      { encoding: "utf8", env: { ...runners, ...quietPowershell(home) } });
    assert.equal(shell.status, 0, shell.stderr);
    if (!(await journalCaughtUp())) return t.skip("there is no journal to read here");
    const pid = `_PID=${shell.stdout.trim()}`;
    assert.equal(journal(pid, "-p", "warning"), "");
    assert.doesNotMatch(journal(pid), /ScriptBlock_Compile|NamedPipeIPC/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a process that was only just ended is waited for", async () => {
  const ended = idleNode();
  ended.kill("SIGKILL");
  assert.equal(ended.signalCode, null, "Node has not seen the exit yet, so reading it at once says nothing");
  assert.equal(await endedBy(ended, "the play's output"), "SIGKILL");
});

test("a process that never ends fails with what the play said", async () => {
  const staying = idleNode();
  try {
    await assert.rejects(endedBy(staying, "the play's output", 1), /has not ended after 1 ms\. The play said:\nthe play's output/);
  } finally {
    staying.kill("SIGKILL");
  }
});

test("a setup play that fails says why", async () => {
  await assert.rejects(mustRun({ run: async () => ({ status: 1, output: "why the play stopped" }) }), /why the play stopped/);
});

test("a holder that ends before it holds its file says so", { timeout: 30_000 }, async () => {
  await assert.rejects(holdFile(join(tmpdir(), "own-nvda-no-such-file")), /ended before it held it/);
});

playTest("a build the worker on a box would refuse is refused with both names, and nothing is written to any box", async (fleet) => {
  fleet.release("a", RIGHT_BUILD);
  fleet.release("b", OLDER_BUILD);
  const refused = await fleet.run(...TWO_BOXES);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(said(refused.output), BOTH_NAMES, refused.output);
  assert.match(refused.output, /Nothing was changed/, refused.output);
  for (const name of ["a", "b"]) assert.equal(existsSync(join(fleet.installedOn(name), "..")), false, `box-${name}\n${refused.output}`);
  const [asked] = fleet.asked("b");
  assert.deepEqual(asked!.args, ["--list"], refused.output);
  const lines = ([ADDON_FILE, ADDON_MANIFEST] as const).map((name) => `${sha256Of(BUILD[name]!)}  ${name}`);
  assert.deepEqual(asked!.stdin!.trim().split(/\r?\n/), lines, `the add-on lines of the list, one a line, and no others\n${refused.output}`);
}, { boxes: 3 });

playTest("the same older build named by the override is installed, with a warning naming both", async (fleet) => {
  fleet.release("a", RIGHT_BUILD);
  fleet.release("b", OLDER_BUILD);
  const unchanged = await fleet.run(...TWO_BOXES, ...fleet.namedPin({}));
  assert.notEqual(unchanged.status, 0, `a pin equal to the file is not the override\n${unchanged.output}`);
  assert.match(said(unchanged.output), BOTH_NAMES, unchanged.output);
  assert.equal(existsSync(fleet.installedOn("b")), false, unchanged.output);
  const named = await fleet.run(...TWO_BOXES, ...fleet.namedPin({ runId: 1 }));
  assert.equal(named.status, 0, named.output);
  assert.match(said(named.output), new RegExp(`WARNING: ${BOTH_NAMES.source}\\. It is installed because -e own_nvda_pin names it`), named.output);
  assert.doesNotMatch(said(named.output), /WARNING: box-a/, named.output);
  for (const name of ["a", "b"]) assert.equal(existsSync(join(fleet.installedOn(name), "nvda.exe")), true, `${name}\n${named.output}`);
}, { boxes: 3 });

playTest("a release with no checker installs as before, with a warning; one the release takes installs without", async (fleet) => {
  fleet.release("a", null);
  const unchecked = await fleet.run(...ONE_BOX);
  assert.equal(unchecked.status, 0, unchecked.output);
  assert.match(said(unchecked.output), new RegExp(`WARNING: box-a: worker release ${RELEASE} does not say which build of our NVDA it needs`), unchecked.output);
  fleet.release("a", RIGHT_BUILD);
  const taken = await fleet.run(...ONE_BOX);
  assert.equal(taken.status, 0, taken.output);
  assert.doesNotMatch(taken.output, /WARNING: box-a/, taken.output);
});

playTest("a checker that cannot answer stops the install, and taking ours off never asks it", async (fleet) => {
  fleet.release("a", { cannot: "the list names no file of the add-on" });
  const stopped = await fleet.run(...ONE_BOX);
  assert.notEqual(stopped.status, 0, stopped.output);
  assert.match(said(stopped.output), /gave no answer \(exit 1\):.*the list names no file of the add-on/, stopped.output);
  assert.equal(existsSync(join(fleet.installed, "..")), false, stopped.output);
  const before = fleet.asked("a").length;
  const removed = await fleet.run(...ONE_BOX, "-e", "own_nvda_state=absent");
  assert.equal(removed.status, 0, removed.output);
  assert.equal(fleet.asked("a").length, before, removed.output);
});
