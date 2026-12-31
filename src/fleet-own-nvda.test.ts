// no-token: gh -- `ownNvdaCommand` runs with the plays, the control machine and `gh` injected.
/**
 * A11-1094, A11-1134: `fleet:own-nvda` alone takes our NVDA off; a put-on finds or fetches its build and asks both plays' gates under one lease, and a
 * put-back undoes a trial. The control machine's commands run under a real `sh`, with `/var/lib/a11y` in a directory of the test's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { driftRecordOf } from "./fleet-drift.ts";
import { ownNvdaCommand, type OwnNvdaDeps } from "./fleet-own-nvda.ts";
import { boxRunFlags } from "./fleet-playbook.ts";
import { ownNvdaExtraVars, type OwnNvdaPin } from "./fleet-deploy-runs/own-nvda.ts";
import type { Verdict } from "./own-nvda-trial/release.ts";
import type { Lease } from "./own-nvda-trial/remove.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

const ARCHIVE = "nvda-2026.3.2-a11ign.zip";
const LIST_NAME = "nvda-2026.3.2-a11ign.files.sha256";
const ZIP = "the add-on build";
const LIST = `${"a".repeat(64)}  userConfig/addons/nvdaSpeechStream/x.py\n${"b".repeat(64)}  library.zip\n`;
const DOWNLOAD = "the artifact as GitHub zips it";
const ROOT = "/var/lib/a11y";
const TICKET = `${ROOT}/own-nvda-trials/A11-932`;

const pinOf = (runId: string, over: Partial<OwnNvdaPin> = {}): OwnNvdaPin => ({ repository: "a11ign/nvda-speech-stream", runId, artifact: "nvda-2026.3.2-a11ign",
  archive: ARCHIVE, archiveSha256: sha(ZIP), fileList: LIST_NAME, fileListSha256: sha(LIST), ...over });
const PRODUCTION = pinOf("51");

const BOXES = ["--owner=A11-932", "--limit=a11y-worker-7"];
const CORE = `--trial-core=${"7".repeat(40)}`;
const TRIAL = [...BOXES, "--trial=nvda-worker@0.30.7", CORE, "--allow-protocol-change"];

type Given = {
  /** The plays' exit statuses, in turn; 0 once they run out. */
  statuses?: number[]; lease?: object;
  /** Folders on the control machine that hold a build, each with the pin its `vars.json` records, or none. */
  held?: Record<string, OwnNvdaPin | null>;
  artifacts?: { name: string; expired?: boolean; digest?: string }[];
  /** What the copy to the control machine does to a file. */
  damage?: (path: string) => boolean;
  planeProduction?: OwnNvdaPin | null;
  verdict?: Verdict | null; records?: object[] | string; leases?: Lease[];
};

/** What the control machine answers a drift re-take with: its clock, then a record read after it with every box on the manifest. */
const retakenRecord = (now: string): string => `${now}\n${JSON.stringify(driftRecordOf({ drift: { failed: false, expected: null, unreadable: null, differences: [], lines: [] },
  probes: [], previous: null, freeze: null, now: new Date(now) }))}`;

/** The drift re-take, answered by the test: its command starts a unit, which must never be asked of this host. Null for any other command. */
function answerRetake(command: string, asked: string[]): string | null {
  if (!command.includes("a11y-fleet-drift.service")) return null;
  asked.push("retake");
  return retakenRecord(new Date(Date.now() + 1000).toISOString());
}

function runShell(command: string): string {
  const ran = spawnSync("sh", ["-c", command], { encoding: "utf8" });
  if (ran.status !== 0) throw new Error(ran.stderr);
  return ran.stdout;
}

/** A control machine in a directory, the command over it, and everything it asked. */
async function observed(args: string[], given: Given = {}) {
  const root = mkdtempSync(join(tmpdir(), "fleet-own-nvda-"));
  const here = (path: string): string => path.replaceAll("/var/lib/a11y-fleet-trials", `${root}/trials`).replaceAll(`${ROOT}/`, `${root}/lib/`);
  const put = (path: string, text: string) => { mkdirSync(dirname(here(path)), { recursive: true }); writeFileSync(here(path), text); };
  for (const [dir, pin] of Object.entries(given.held ?? {})) {
    put(`${dir}/${pin?.archive ?? ARCHIVE}`, ZIP);
    put(`${dir}/${pin?.fileList ?? LIST_NAME}`, LIST);
    if (pin) put(`${dir}/vars.json`, JSON.stringify({ own_nvda_pin: pin, own_nvda_archive_dir: dir }));
  }
  if (given.records) put("/var/lib/a11y-fleet-trials/trials.json", typeof given.records === "string" ? given.records : JSON.stringify(given.records));
  const plays: string[][] = [];
  const asked: string[] = [];
  const said: string[] = [];
  const gh: string[] = [];
  const checked: { version: string; lines: string[] }[] = [];
  /** What the play would be given by its own argument parsing, read while the pin file the command wrote is still there. */
  const extraVars: string[] = [];
  const deps: OwnNvdaDeps = {
    play: async (playArgs) => {
      plays.push(playArgs);
      if (playArgs[0] === "--playbook=own-nvda.yml") {
        const parsed = boxRunFlags({ chosen: "own-nvda.yml", limitFlag: "a11y-worker-7", argv: playArgs });
        extraVars.push("refusal" in parsed ? parsed.refusal : ownNvdaExtraVars(parsed.ownNvda!));
      }
      return given.statuses?.[plays.length - 1] ?? 0;
    },
    remote: (command) => {
      // A11-1163: a release handed to the control machine is noted, and never run by this host's own systemd-run.
      const lease = /^(systemd-run) |deploy-lease\.ts (\S+)/.exec(command);
      if (lease) {
        asked.push(lease[1] ? "release-after-play" : lease[2]!);
        return JSON.stringify(given.lease ?? { taken: true, takenAt: 1 });
      }
      return answerRetake(command, asked) ?? runShell(here(command));
    },
    send: (local, path) => {
      copyFileSync(local, here(path));
      if (given.damage?.(path)) writeFileSync(here(path), "cut short");
    },
    gh: (ghArgs, into) => {
      gh.push(ghArgs[1]!);
      if (into) {
        assert.ok(ghArgs.includes("-H"), "a download with no flag is answered empty by a caching gh wrapper");
        writeFileSync(into, DOWNLOAD);
        return "";
      }
      return JSON.stringify({ artifacts: (given.artifacts ?? [{ name: "nvda-2026.3.2-a11ign" }]).map((artifact, id) => ({ id, expired: false, digest: `sha256:${sha(DOWNLOAD)}`, ...artifact })) });
    },
    unzip: (_archive, directory) => {
      writeFileSync(join(directory, ARCHIVE), ZIP);
      writeFileSync(join(directory, LIST_NAME), LIST);
    },
    askRelease: (version, lines) => {
      checked.push({ version, lines });
      return given.verdict === undefined ? { accepted: true, found: "a", needed: "a" } : given.verdict;
    },
    leases: () => given.leases ?? [],
    production: () => PRODUCTION,
    planeProduction: () => given.planeProduction === undefined ? PRODUCTION : given.planeProduction,
    say: (line) => said.push(line),
  };
  try {
    const status = await ownNvdaCommand(args, deps);
    const there = (path: string) => existsSync(here(path));
    const read = (path: string) => readFileSync(here(path), "utf8");
    const state = { pinnedHeld: there(`${ROOT}/own-nvda/${ARCHIVE}`) && read(`${ROOT}/own-nvda/${ARCHIVE}`) === ZIP, ticket: there(TICKET), copied: there(`${TICKET}/52/${ARCHIVE}`), vars: there(`${TICKET}/52/vars.json`) ? JSON.parse(read(`${TICKET}/52/vars.json`)) as unknown : null };
    return { status, plays, asked, said: said.join(""), gh, checked, extraVars, ...state };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("A11-933: --fetch-pinned puts the pinned build where a deploy reads it, over an older one, and touches no box", async () => {
  const cases: NonNullable<Given["held"]>[] = [{}, { [`${ROOT}/own-nvda`]: null }];
  for (const held of cases) {
    const production = Object.keys(held).length > 0;
    const run = await observed(["--fetch-pinned"], { held });
    assert.deepEqual([run.status, run.pinnedHeld, run.plays, run.asked], [0, true, [], []], run.said);
    assert.equal(run.gh.length, production ? 0 : 2, "a build that is there with the pin's hashes is not fetched again");
    assert.match(run.said, production ? /already was in/ : /is now in/);
  }
  assert.equal((await observed(["--fetch-pinned", ...BOXES])).status, 2, "it names no box");
});

const leaseOf = (play: string[]): string => play.find((arg) => arg.startsWith("--lease="))!;
const pinFileOf = (play: string[]): string => play.find((arg) => arg.startsWith("--own-nvda-pin="))!;

const KEPT = { [`${ROOT}/own-nvda-52`]: pinOf("52") };

test("A11-1134: a trial with a kept build runs both plays' gates, then both plays, with exactly these arguments, under one lease", async () => {
  // Boxes 2 to 5 are parked: the command names none of them. An old command line still may, and own-nvda.yml is never given it.
  for (const old of [[], ["--allow-offline=a11y-worker-2"]]) {
    const run = await observed([...TRIAL, "--own-nvda-run=52", ...old], { held: KEPT });
    assert.equal(run.status, 0, run.said);
    assert.deepEqual(run.asked, ["take", "release"]);
    const lease = leaseOf(run.plays[0]!);
    assert.match(lease, /^--lease=fleet-deploy:A11-932:/);
    const pin = pinFileOf(run.plays[1]!);
    const deploy = ["--playbook=deploy.yml", ...TRIAL, ...old, lease, "--own-nvda-follows"];
    const own = ["--playbook=own-nvda.yml", ...BOXES, pin, `--own-nvda-dir=${ROOT}/own-nvda-52`, lease];
    assert.deepEqual(run.plays, [[...deploy, "--preflight"], [...own, "--preflight"], deploy, [...own, "--wait=10"]]);
    assert.deepEqual(run.gh, [], "a held build is not fetched");
    assert.equal(run.extraVars[1], ` -e own_nvda_state=present -e '${JSON.stringify({ own_nvda_pin: pinOf("52"), own_nvda_archive_dir: `${ROOT}/own-nvda-52` })}'`);
  }
});

test("A11-1134: the production pin is found in the default folder, and the play is told nothing of it", async () => {
  const run = await observed(TRIAL, { held: { [`${ROOT}/own-nvda`]: null } });
  assert.equal(run.status, 0, run.said);
  assert.deepEqual(run.plays.at(-1), ["--playbook=own-nvda.yml", ...BOXES, leaseOf(run.plays[0]!), "--wait=10"]);
  assert.equal(run.extraVars.at(-1), " -e own_nvda_state=present");
  assert.deepEqual(run.gh, []);
  // Named by its run id it is still the production pin, and one held elsewhere passes only its folder, so the play still refuses what the release refuses.
  const elsewhere = await observed([...BOXES, "--own-nvda-run=51"], { held: { [`${ROOT}/own-nvda-51`]: null } });
  assert.equal(elsewhere.extraVars.at(-1), ` -e own_nvda_state=present -e '${JSON.stringify({ own_nvda_archive_dir: `${ROOT}/own-nvda-51` })}'`, elsewhere.said);
  assert.ok(!elsewhere.plays.at(-1)!.some((arg) => arg.startsWith("--wait")), "without a trial there is no first play to wait after");
});

test("A11-1134: without --trial the build is made ready and one play is asked and run", async () => {
  const run = await observed([...BOXES, "--own-nvda-run=52"], { held: KEPT });
  assert.equal(run.status, 0, run.said);
  assert.deepEqual(run.plays.map((play) => [play[0], play.includes("--preflight")]), [["--playbook=own-nvda.yml", true], ["--playbook=own-nvda.yml", false]]);
  assert.deepEqual(run.checked, [], "the play asks the release on the box");
  const own = await observed([...BOXES, "--own-nvda-run=52", "--lease=mine"], { held: KEPT });
  assert.deepEqual([own.asked, leaseOf(own.plays[1]!)], [[], "--lease=mine"], "the caller's lease is used, and left alone");
});

test("A11-1134: a build of the ticket's own folder is used as it is", async () => {
  const run = await observed([...BOXES, "--own-nvda-run=52"], { held: { [`${TICKET}/52`]: pinOf("52") } });
  assert.deepEqual([run.status, run.gh, run.plays[1]!.includes(`--own-nvda-dir=${TICKET}/52`)], [0, [], true], run.said);
  // A folder whose vars.json is of another run, or whose file is not the recorded one, does not count.
  for (const held of [pinOf("53"), pinOf("52", { archiveSha256: sha("other") })]) {
    const fetched = await observed([...BOXES, "--own-nvda-run=52"], { held: { [`${ROOT}/own-nvda-52`]: held } });
    assert.equal(fetched.gh.length, 2, fetched.said);
  }
});

test("A11-1134: a build that is not held is fetched, copied to the ticket's folder and recorded there", async () => {
  const run = await observed([...TRIAL, "--own-nvda-run=52"]);
  assert.equal(run.status, 0, run.said);
  assert.deepEqual(run.gh, ["repos/a11ign/nvda-speech-stream/actions/runs/52/artifacts", "repos/a11ign/nvda-speech-stream/actions/artifacts/0/zip"]);
  assert.equal(run.copied, true);
  assert.deepEqual(run.vars, { own_nvda_pin: pinOf("52"), own_nvda_archive_dir: `${TICKET}/52` });
  assert.ok(run.plays.at(-1)!.includes(`--own-nvda-dir=${TICKET}/52`), String(run.plays.at(-1)));
  assert.deepEqual(run.checked, [{ version: "0.30.7", lines: [`${"a".repeat(64)}  userConfig/addons/nvdaSpeechStream/x.py`] }]);
});

test("A11-1134: a pin file is found by its own path or beside the other kept folders, and fetched against its hashes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "own-nvda-pin-"));
  try {
    const file = join(dir, "pin.json");
    const relative = pinOf("52", { archive: `../own-nvda-52/${ARCHIVE}`, fileList: `../own-nvda-52/${LIST_NAME}` });
    writeFileSync(file, JSON.stringify(relative));
    // Today's `../own-nvda-...` pins, resolved from the default folder, which exists.
    const run = await observed([...BOXES, `--own-nvda-pin=${file}`], { held: { [`${ROOT}/own-nvda-52`]: null, [`${ROOT}/own-nvda`]: pinOf("9", { archive: "x", fileList: "y" }) } });
    assert.deepEqual([run.status, run.plays[1]!.includes(`--own-nvda-pin=${file}`), run.gh], [0, true, []], run.said);
    const fetched = await observed([...BOXES, `--own-nvda-pin=${file}`]);
    assert.equal(fetched.status, 0, fetched.said);
    assert.equal(fetched.extraVars.at(-1), ` -e own_nvda_state=present -e '${JSON.stringify({ own_nvda_pin: pinOf("52"), own_nvda_archive_dir: `${TICKET}/52` })}'`);
    writeFileSync(file, JSON.stringify(pinOf("52", { fileListSha256: sha("other") })));
    const wrong = await observed([...BOXES, `--own-nvda-pin=${file}`]);
    assert.deepEqual([wrong.status, wrong.plays.length, wrong.ticket], [2, 0, false], wrong.said);
    assert.match(wrong.said, /does not have the pin's hashes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A11-1134: a build that cannot be had runs no play, releases the lease and leaves no folder", async () => {
  const cases: [Given, RegExp][] = [
    [{ artifacts: [] }, /holds 0 unexpired nvda-\*-a11ign artifacts/],
    [{ artifacts: [{ name: "nvda-2026.3.2-a11ign", expired: true }] }, /holds 0 unexpired/],
    [{ artifacts: [{ name: "nvda-2026.3.2-a11ign" }, { name: "nvda-2026.1.1-a11ign" }] }, /holds 2 unexpired/],
    [{ artifacts: [{ name: "nvda-2026.3.2" }] }, /holds 0 unexpired/],
    [{ artifacts: [{ name: "nvda-2026.3.2-a11ign", digest: `sha256:${sha("other")}` }] }, /is not the artifact/],
    [{ damage: (path) => path.endsWith(".zip") }, /does not have the hashes of what was sent/],
  ];
  for (const [given, why] of cases) {
    const run = await observed([...TRIAL, "--own-nvda-run=52"], given);
    assert.deepEqual([run.status, run.plays.length, run.ticket], [2, 0, false], run.said);
    assert.match(run.said, why);
    assert.deepEqual(run.asked, ["take", "release"]);
  }
});

test("A11-1134: a build the trial release refuses stops the production pin before any play; a named one goes on with a warning", async () => {
  const refused: Verdict = { accepted: false, found: "run 51", needed: "run 99" };
  const production = await observed(TRIAL, { held: { [`${ROOT}/own-nvda`]: null }, verdict: refused });
  assert.deepEqual([production.status, production.plays.length, production.asked], [2, 0, ["take", "release"]]);
  assert.match(production.said, /REFUSING: the build is run 51, and worker release 0\.30\.7 needs run 99\./);
  const named = await observed([...TRIAL, "--own-nvda-run=52"], { verdict: refused });
  assert.deepEqual([named.status, named.plays.length], [0, 4], named.said);
  assert.match(named.said, /WARNING: the build is run 51, and worker release 0\.30\.7 needs run 99\. It is installed because it was named\./);
  // A refused production pin that this run fetched leaves nothing behind.
  const fetched = await observed([...TRIAL, "--own-nvda-run=51"], { verdict: refused });
  assert.deepEqual([fetched.status, fetched.gh.length, fetched.ticket], [2, 2, false], fetched.said);
  const older = await observed([...TRIAL, "--own-nvda-run=52"], { held: KEPT, verdict: null });
  assert.equal(older.status, 0);
  assert.match(older.said, /0\.30\.7 does not say which build of our NVDA it needs/);
});

test("A11-1134: a gate of either play that refuses leaves no play run, the lease released and the fetched folder gone", async () => {
  for (const [statuses, ran] of [[[2], 1], [[0, 2], 2], [[3], 1], [[255], 1]] as const) {
    const run = await observed([...TRIAL, "--own-nvda-run=52"], { statuses: [...statuses] });
    assert.equal(run.status, statuses.at(-1));
    assert.equal(run.plays.length, ran);
    assert.ok(run.plays.every((play) => play.includes("--preflight")), "no play changed a box");
    assert.deepEqual(run.asked, ["take", "release"]);
    assert.equal(run.ticket, false);
  }
});

test("A11-1134: a folder this run fetched stays while another lease of the ticket may be using it", async () => {
  const run = await observed([...TRIAL, "--own-nvda-run=52"], { statuses: [2], leases: [lease({})] });
  assert.deepEqual([run.status, run.ticket], [2, true], run.said);
  assert.match(run.said, /is kept: A11-932 has another live lease, other/);
});

test("A11-1094, A11-1163: a trial worker that did not deploy stops there; while a play may still be on the boxes, the control machine releases the lease after it", async () => {
  for (const [exit, released] of [[2, true], [3, true], [6, true], [4, false], [7, false], [255, false]] as const) {
    const run = await observed(TRIAL, { held: { [`${ROOT}/own-nvda`]: null }, statuses: [0, 0, exit] });
    assert.equal(run.status, exit);
    assert.equal(run.plays.length, 3, "our NVDA is not put on after a failed trial");
    assert.equal(run.asked.includes("release"), released, String(exit));
    assert.equal(run.asked.includes("release-after-play"), !released, String(exit));
    assert.match(run.said, /--put-back --owner=A11-932 --limit=a11y-worker-7 --allow-protocol-change/);
  }
  const second = await observed(TRIAL, { held: { [`${ROOT}/own-nvda`]: null }, statuses: [0, 0, 0, 2] });
  assert.equal(second.status, 2);
  assert.match(second.said, /our NVDA was NOT put on \(exit 2\)\. Put the boxes back with: pnpm run fleet:own-nvda -- --put-back/);
});

const PUT_BACK = ["--put-back", ...BOXES, "--allow-protocol-change", "--allow-offline=a11y-worker-2"];
const MINE = { [`${TICKET}/52`]: pinOf("52") };

test("A11-1134: a put-back asks both gates, deploys the manifest's worker, takes our NVDA off and removes the ticket's folder", async () => {
  const run = await observed(PUT_BACK, { held: MINE });
  assert.equal(run.status, 0, run.said);
  const lease = leaseOf(run.plays[0]!);
  const deploy = ["--playbook=deploy.yml", "--limit=a11y-worker-7", "--allow-protocol-change", "--allow-offline=a11y-worker-2", lease, "--own-nvda-follows"];
  const own = ["--playbook=own-nvda.yml", ...BOXES, "--off", lease];
  assert.deepEqual(run.plays, [[...deploy, "--preflight"], [...own, "--preflight"], deploy, [...own, "--wait=10"]]);
  assert.deepEqual(run.asked, ["take", "release", "retake"], "A11-1166: the drift is read again once the boxes are let go");
  assert.equal(run.ticket, false);
});

test("A11-1134: a put-back that fails part-way keeps the folder and says to run it again", async () => {
  for (const [statuses, ran, stoppedAt] of [[[0, 0, 1], 3, "deploy\\.yml"], [[0, 0, 0, 1], 4, "own-nvda\\.yml"]] as const) {
    const run = await observed(PUT_BACK, { held: MINE, statuses: [...statuses] });
    assert.deepEqual([run.status, run.plays.length, run.ticket], [1, ran, true], run.said);
    assert.match(run.said, new RegExp(`the boxes are NOT all back \\(${stoppedAt}, exit 1\\)[\\s\\S]*Finish it with: pnpm run fleet:own-nvda -- --put-back`));
    assert.deepEqual(run.asked, ["take", "release", "retake"]);
  }
  const refused = await observed(PUT_BACK, { held: MINE, statuses: [0, 2] });
  assert.deepEqual([refused.status, refused.plays.length, refused.ticket, refused.asked], [2, 2, true, ["take", "release"]]);
  assert.match(refused.said, /the boxes are NOT all back \(gates, exit 2\)[\s\S]*Finish it with:/, "a second try that a gate refuses still says what is left");
});

const record = (owner: string, ownNvda?: string) => ({ box: "a11y-worker-9", owner, release: "manifest", code: "manifest", core: "manifest", startedAt: "2026-12-29T00:00:00Z", ...(ownNvda ? { ownNvda } : {}) });
const lease = (over: Partial<Lease>): Lease => ({ id: "other", kind: "maintain", label: "A11-932", ...over });

test("A11-1134: after --off or a put-back the folder stays while a box or another lease of the ticket needs it", async () => {
  const off = ["--off", ...BOXES];
  const removed = await observed(off, { held: MINE, records: [record("A11-1", "x"), record("A11-932")], leases: [lease({ label: "A11-1" }), lease({ kind: "read" })] });
  assert.deepEqual([removed.status, removed.ticket, removed.plays], [0, false, [["--playbook=own-nvda.yml", ...BOXES, "--off"]]], removed.said);
  const recorded = await observed(off, { held: MINE, records: [record("A11-932", "x")] });
  assert.deepEqual([recorded.status, recorded.ticket], [0, true]);
  assert.match(recorded.said, /is kept: a11y-worker-9 still carries our NVDA for A11-932/);
  const leased = await observed(off, { held: MINE, leases: [lease({})] });
  assert.deepEqual([leased.status, leased.ticket], [0, true]);
  assert.match(leased.said, /is kept: A11-932 has another live lease, other/);
  const mine = await observed([...off, "--lease=other"], { held: MINE, leases: [lease({})] });
  assert.equal(mine.ticket, false, "the run's own lease does not keep it");
  const unread = await observed(off, { held: MINE, records: "not json" });
  assert.deepEqual([unread.status, unread.ticket], [1, true]);
  assert.match(unread.said, /the boxes are back, but .* was NOT removed/);
  const failed = await observed(off, { held: MINE, statuses: [2] });
  assert.deepEqual([failed.status, failed.ticket], [2, true]);
  // No folder of the ticket's: nothing to ask, so a command without one never fails on the records.
  assert.equal((await observed(off, { records: "not json" })).status, 0);
});

test("A11-1134: a folder made by hand is never removed", async () => {
  const run = await observed(PUT_BACK, { held: KEPT });
  assert.equal(run.status, 0, run.said);
  assert.doesNotMatch(run.said, /removed/);
});

test("A11-1094, A11-1134: what the command line shows to be wrong starts nothing", async () => {
  const cases: [string[], RegExp][] = [
    [[...TRIAL, "--off"], /refusing --off with --trial/],
    [[...TRIAL, "--put-back"], /refusing --put-back with --trial/],
    [["--off", "--put-back", ...BOXES], /refusing --off with --put-back/],
    [[...TRIAL, "--lease=x"], /refusing --lease=x: fleet:own-nvda does not take it with --trial/],
    [[...TRIAL, "--wait=5"], /refusing --wait/],
    [[...BOXES, CORE], /does not take it without --trial/],
    [[...BOXES, "--own-nvda-pn=x"], /refusing --own-nvda-pn=x/],
    [["--off", ...BOXES, "--own-nvda-pin=x"], /does not take it with --off/],
    [[...PUT_BACK, "--own-nvda-run=52"], /refusing --own-nvda-run with --put-back/],
    [["--off", ...BOXES, "--own-nvda-run=52"], /refusing --own-nvda-run with --off/],
    [[...BOXES, "--own-nvda-run=52", "--own-nvda-pin=x"], /refusing --own-nvda-run with --own-nvda-pin/],
    [[...BOXES, "--own-nvda-run=5x2"], /digits only/],
    [[...BOXES, "--own-nvda-pin=/nonexistent/pin.json"], /the pin cannot be read/],
    [[...TRIAL, "--own-nvda-pin=/nonexistent/pin.json"], /the pin cannot be read/],
    [["--limit=a11y-worker-7"], /owner/],
    [[...BOXES, "--trial=other@1.0.0", CORE], /only the nvda-worker layer/],
    [["--owner=A11-932"], /without --limit/],
    [["--owner=A11-932", "--limit=a11y_workers"], /without --limit/],
    [["--put-back", "--owner=A11-932"], /without --limit/],
  ];
  for (const [args, why] of cases) {
    const run = await observed(args);
    assert.deepEqual([run.status, run.plays.length, run.asked.length], [2, 0, 0], args.join(" "));
    assert.match(run.said, why, args.join(" "));
  }
  const held = await observed(TRIAL, { lease: { taken: false, reason: "a11y-worker-7 is held by fleet-jobs:j" } });
  assert.deepEqual([held.status, held.plays.length], [2, 0]);
  assert.match(held.said, /held by fleet-jobs:j/);
});
