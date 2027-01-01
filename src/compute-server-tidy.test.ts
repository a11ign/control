/**
 * WHAT THE COMPUTE SERVER KEEPS OF FORESAY'S PASSES AND WHAT IT REMOVES (A11-1239), on a made-up home: the removal is run as the playbook and the gate run it, and the gate as sshd runs it. A stand-in
 * `systemctl` says which passes are at work and what their units were started with, and the test says how much disk is free.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { skip } from "./checkout-follow/fleet-jobs-install-play.fixture.ts";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const TIDY = join(ANSIBLE, "compute/files/foresay_tidy.py");
const GATE = join(ANSIBLE, "compute/files/foresay-gate.py");
const SHARE = ".local/share/a11ign";
const OUT = `${SHARE}/dev-loop/out`;
const SHARED = `${SHARE}/dev-loop/readings`;
const own = (name: string) => `${SHARE}/dev-loop-${name}/readings`;
const PLENTY = "100000000000";
const NONE_LEFT = "12000000000";

type Ran = { status: number | null; said: string; refused: string };
type Server = {
  home: string;
  put: (path: string, hoursOld?: number, text?: string) => void;
  /** A finished pass of some pages, as the gate and dev_loop.sh leave one. */
  pass: (name: string, hoursOld: number, more?: { full?: boolean; ended?: boolean; readings?: string }) => void;
  tidy: (word: string, env?: Record<string, string>) => Ran;
  ask: (asked: string, env?: Record<string, string>) => Ran;
  files: () => string[];
};

/** Every file and link below `folder`; no link is gone through. */
const filesBelow = (folder: string, path = ""): string[] => readdirSync(join(folder, path), { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? filesBelow(folder, join(path, entry.name)) : [join(path, entry.name)]);

function onAServer(look: (server: Server) => void) {
  const home = mkdtempSync(join(tmpdir(), "foresay-tidy-"));
  const put: Server["put"] = (path, hoursOld = 100, text = "x") => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
    const at = new Date(Date.now() - hoursOld * 3_600_000);
    utimesSync(join(home, path), at, at);
  };
  const pass: Server["pass"] = (name, hoursOld, { full = false, ended = true, readings = `${own(name)}/pass-${name}` } = {}) => {
    put(`runs/${name}/log`, hoursOld);
    if (ended) put(`runs/${name}/ended`, hoursOld, "0\n");
    put(`${OUT}/${name}/pass.json`, hoursOld, JSON.stringify({ readings: join(home, readings), ...(full ? {} : { only: "18100" }) }));
    if (full) put(`${OUT}/${name}/dev-figure.json`, hoursOld, "{}");
    put(`${OUT}/${name}/work/round/held-out`, hoursOld);
    put(`${OUT}/${name}/scored/round/manifest`, hoursOld);
    put(`${readings}/recordings.json`, hoursOld);
    put(`${readings}/160.0.1.1/batches/pages-000/recording-1.jsonl.gz`, hoursOld);
  };
  const run = (script: string, words: string[], env: Record<string, string>): Ran => {
    const { status, stdout, stderr } = spawnSync("python3", [script, ...words], { encoding: "utf8", env: { HOME: home, PATH: `${join(home, "bin")}:${process.env["PATH"]}`, FORESAY_GATE_FREE_BYTES: PLENTY, FORESAY_GATE_PROC: join(home, "proc"), ...env } });
    return { status, said: stdout, refused: stderr };
  };
  try {
    mkdirSync(join(home, "bin"));
    // `at-work` holds the units that are active.
    writeFileSync(join(home, "bin/systemctl"), '#!/bin/sh\nfor unit; do :; done\ngrep -qx "$unit" "$HOME/at-work" 2>/dev/null\n', { mode: 0o755 });
    look({ home, put, pass, tidy: (word, env = {}) => run(TIDY, word.split(" "), env), ask: (asked, env = {}) => run(GATE, [], { SSH_ORIGINAL_COMMAND: asked, ...env }),
      files: () => filesBelow(home).sort() });
  } finally {
    execFileSync("chmod", ["-R", "u+rwx", home]);
    rmSync(home, { recursive: true, force: true });
  }
}

const gone = (before: string[], after: string[]) => before.filter((path) => !after.includes(path));
const ofPass = (name: string) => [`${OUT}/${name}/work/round/held-out`, `${own(name)}/pass-${name}/160.0.1.1/batches/pages-000/recording-1.jsonl.gz`, `${own(name)}/pass-${name}/recordings.json`];

test("of an old pass the readings and the scoring's scratch go, and its tables, misses and logs stay", () => onAServer(({ home, put, pass, tidy, files }) => {
  pass("old", 100);
  const scores = ["dev-figure.txt", "only-pages.txt", "miss-groups.md", "lists-figures.json", "build.log", "only/after/scored/round/manifest"].map((each) => `${OUT}/old/${each}`);
  scores.push(`${OUT}/old/units/units.jsonl`, `${OUT}/old/replay-work/sweep-plans.json`);
  const scratch = ["scrolled/work/a", "scrolled/readings/a", "only/after/work/a", "only/scrolled/readings/a", "replayed/a", "replayed-before/a", "replay-work/160.0.1.1/pages-000/a"].map((each) => `${OUT}/old/${each}`);
  scratch.push(`${own("old")}/spoiled-pass-old-20270101T000000Z-7/batches/a`, `${SHARED}/spoiled-pass-old/batches/a`);      // what is kept of a spoiled reading is raw too
  for (const path of [...scores, ...scratch]) put(path);
  const before = files();
  const ran = tidy("remove");
  assert.equal(ran.status, 0, ran.refused);
  assert.deepEqual(gone(before, files()), [...ofPass("old"), ...scratch].sort());
  assert.match(ran.said, /removed 0\.0 GB: \.local\/share\/a11ign\/dev-loop-old\/readings\/pass-old\n/);
  assert.match(ran.said, /removed 10 folders and freed 0\.0 GB \(readings 0\.0 GB, scratch 0\.0 GB, unfinished 0\.0 GB\); 100\.0 GB free/);
  assert.match(readFileSync(join(home, "runs/old/readings-removed"), "utf8"), /^\d{4}-\d\d-\d\d\n$/);
  assert.equal(readFileSync(join(home, OUT, "old/readings-removed"), "utf8"), readFileSync(join(home, "runs/old/readings-removed"), "utf8"));
}));

test("a list says what would go and why the rest is kept, and changes nothing", () => onAServer(({ pass, tidy, files }) => {
  pass("old", 100);
  pass("new", 23);
  const before = files();
  const ran = tidy("list");
  assert.equal(ran.status, 0, ran.refused);
  assert.match(ran.said, /keeps the readings of new: of the last 24 hours\n/);
  assert.match(ran.said, /would remove 0\.0 GB: \.local\/share\/a11ign\/dev-loop-old\/readings\/pass-old\n/);
  assert.match(ran.said, /would remove 3 folders and free 0\.0 GB \(readings 0\.0 GB, scratch 0\.0 GB, unfinished 0\.0 GB\); 100\.0 GB free/);
  assert.doesNotMatch(ran.said, /dev-loop-new/);      // its scratch goes, and its readings stay
  assert.deepEqual(files(), before);
}));

const readingsOf = (name: string) => ofPass(name).filter((path) => path.includes("/readings/"));
const scratchOf = (name: string) => `${OUT}/${name}/work/round/held-out`;

test("readings stay for the newest three full passes, every other full pass of 48 hours and the rest of 24", () => onAServer(({ put, pass, tidy, files }) => {
  for (const [name, hours] of [["full-1", 10], ["full-2", 20], ["full-3", 30], ["full-47", 47], ["full-49", 49]] as const) pass(name, hours, { full: true });
  pass("some-23", 23);
  pass("some-25", 25);
  pass("scored-again", 25, { full: true });      // a figure of readings scored again is no full pass
  put(`${OUT}/scored-again/pass.json`, 25, JSON.stringify({ scoreOnly: true }));
  const before = files();
  tidy("remove");
  const removed = gone(before, files()).filter((path) => path.includes("/readings/"));
  assert.deepEqual(removed, ["full-49", "scored-again", "some-25"].flatMap(readingsOf).sort());
}));

test("a failed full pass takes none of the three places of the good ones, and keeps its own readings 48 hours", () => onAServer(({ home, put, pass, tidy, files }) => {
  for (const [name, hours] of [["good-1", 100], ["good-2", 200], ["good-3", 300]] as const) pass(name, hours, { full: true });
  for (const [name, hours] of [["failed", 60], ["failed-lately", 47]] as const) {
    pass(name, hours, { full: true });
    put(`runs/${name}/ended`, hours, "1\n");
  }
  pass("failed-by-hand", 60, { full: true });      // dev_loop.sh made its figure and ended before its pass.json
  rmSync(join(home, "runs/failed-by-hand"), { recursive: true });
  rmSync(join(home, OUT, "failed-by-hand/pass.json"));
  const before = files();
  tidy("remove");
  const removed = gone(before, files()).filter((path) => path.includes("/readings/"));
  assert.deepEqual(removed, ["failed", "failed-by-hand"].flatMap(readingsOf).sort());
}));

test("the scratch of a pass goes one hour after its end, also of a full pass or one named with --before", () => onAServer(({ home, put, pass, tidy, files }) => {
  pass("full", 1.5, { full: true });
  pass("base", 1.5);
  pass("just-ended", 0.5);
  pass("marked", 5);
  put("runs/marked/keep");
  pass("read-now", 5);
  pass("waiting", 0.2, { ended: false, readings: `${OUT}/read-now/scrolled/readings` });      // a pass under way reads that very folder
  put(`${OUT}/read-now/scrolled/readings/160.0.1.1/report.json`);
  put("runs/waiting/before", 0.2, "base\n");
  writeFileSync(join(home, "at-work"), "foresay-pass-waiting\n");
  const before = files();
  tidy("remove");
  assert.deepEqual(gone(before, files()), ["base", "full", "read-now"].map(scratchOf).sort());
}));

test("what next_batch.py, miss_groups.py, why.py and --before open of an old pass stays", () => onAServer(({ home, put, pass, tidy }) => {
  pass("old", 100);
  const opened = [
    "pass.json", "dev-figure.json", "units/units.jsonl",      // next_batch.py KEPT_BEFORE; miss_groups.py and why.py
    "scored/round/manifest", "only/after/scored/round/manifest",      // only_pages.py changed_records, for --before
    "replay-work/sweep-plans.json",      // why.py
    "miss-groups.json",      // miss_groups.py writes it, the next tickets read it
  ];
  for (const each of opened.slice(1)) put(`${OUT}/old/${each}`);
  tidy("remove");
  for (const each of opened) assert.equal(existsSync(join(home, OUT, "old", each)), true, each);
  assert.equal(existsSync(join(home, OUT, "old/work")), false);
}));

test("under 60 GB the run before a pass takes the oldest readings first, until there is that much", () => onAServer(({ home, put, pass, tidy, files }) => {
  tidy("remove");
  for (const [name, hours] of [["full-1", 2], ["full-2", 3], ["full-3", 4], ["full-4", 11]] as const) pass(name, hours, { full: true });
  pass("older", 10);
  pass("newer", 5);
  pass("young", 0.5);
  put(`${SHARED}/pass-7/recordings.json`, 20);      // of a full pass started by hand, which may still be scoring them: nothing says it ended
  const readingsLeft = () => ["full-1", "full-2", "full-3", "full-4", "older", "newer", "young"].filter((name) => existsSync(join(home, own(name), `pass-${name}`)));
  const short = { FORESAY_GATE_FREE_BYTES: "59999999999" };
  tidy("auto", short);      // the daily run takes no age down
  assert.equal(readingsLeft().length, 7);
  const ran = tidy("before-pass out", short);
  assert.equal(ran.status, 0, ran.refused);
  assert.match(ran.said, /under 60\.0 GB free: readings older than one hour go too, the oldest first/);
  assert.deepEqual(readingsLeft(), ["full-1", "full-2", "full-3", "older", "newer", "young"]);      // one was enough
  const before = files();
  assert.equal(tidy("before-pass out", { FORESAY_GATE_FREE_BYTES: NONE_LEFT }).status, 75);      // the floor of 30 GB stays
  assert.deepEqual(gone(before, files()), [...readingsOf("newer"), ...readingsOf("older")].sort());
}));

test("a pass whose pass.json cannot be read keeps its raw readings and is said, and counts as no full pass", () => onAServer(({ put, pass, tidy, files }) => {
  pass("old", 100);
  pass("empty", 100);
  put(`${OUT}/empty/pass.json`, 100, "");      // as a pass that ends on a full disk leaves it
  pass("not-an-object", 100);
  put(`${OUT}/not-an-object/pass.json`, 100, "[1]");
  for (const [name, hours] of [["full-1", 500], ["full-2", 400], ["full-3", 300], ["torn", 200]] as const) pass(name, hours, { full: true });
  put(`${OUT}/torn/pass.json`, 200, '{"readings": ');
  const before = files();
  const ran = tidy("remove");
  assert.equal(ran.status, 0, ran.refused);
  assert.match(ran.said, /dev-loop\/out\/empty\/pass\.json cannot be read: its pass keeps its raw readings\n/);
  assert.deepEqual(gone(before, files()), [...ofPass("old"), ...["empty", "not-an-object", "torn", "full-1", "full-2", "full-3"].map(scratchOf)].sort());
  assert.match(tidy("list").said, /keeps the readings of torn: its pass\.json cannot be read\n/);
}));

test("where it cannot be told which readings are needed, none go, and the scratch still does", () => {
  const unknowns: Record<string, (server: Server) => string> = {
    "a pass marked keep": ({ put, pass }) => { pass("marked", 100); put("runs/marked/keep"); put(`${OUT}/marked/pass.json`, 100, ""); return "out/marked/pass.json"; },
    "a pass under way": ({ home, put, pass }) => { pass("waiting", 1, { ended: false }); put(`${OUT}/waiting/pass.json`, 1, ""); writeFileSync(join(home, "at-work"), "foresay-pass-waiting\n"); return "out/waiting/pass.json"; },
    "the record of the last full pass": ({ put }) => { put(`${SHARE}/dev-loop-last-full.json`, 100, "{"); return "dev-loop-last-full.json"; },
    "the last full pass it names": ({ home, put }) => { put("elsewhere/pass.json", 100, ""); put(`${SHARE}/dev-loop-last-full.json`, 100, JSON.stringify({ out: join(home, "elsewhere") })); return "elsewhere/pass.json"; },
  };
  for (const [what, make] of Object.entries(unknowns)) {
    onAServer((server) => {
      server.pass("old", 100);
      const file = make(server);
      const before = server.files();
      const ran = server.tidy("remove");
      assert.equal(ran.status, 0, ran.refused);
      assert.ok(ran.said.includes(`${file} cannot be read, so which readings are needed is not known`), `${what}: ${ran.said}`);
      assert.deepEqual(gone(before, server.files()), [scratchOf("old")], what);
    });
  }
});

test("readings that a running score or replay is given stay", () => onAServer(({ home, put, pass, tidy, files }) => {
  for (const name of ["scored", "replayed", "score-only", "replay-of", "old"]) pass(name, 100);
  const readings = (name: string) => join(home, own(name), `pass-${name}`);
  for (const [process, flag, name] of [["1", "--readings", "scored"], ["2", "--recordings", "replayed"], ["3", "--score-only", "score-only"], ["4", "--replay", "replay-of"]]) put(`proc/${process}/cmdline`, 0, ["sh", "x", flag!, readings(name!), ""].join("\0"));
  const before = files();
  tidy("remove");
  assert.deepEqual(gone(before, files()).filter((path) => path.includes("/readings/")), readingsOf("old"));
}));

test("the list says what it would free by kind", () => onAServer(({ home, pass, tidy }) => {
  pass("old", 100);
  writeFileSync(join(home, OUT, "old/work/large"), Buffer.alloc(60_000_000, 1));
  assert.match(tidy("list").said, /free 0\.1 GB \(readings 0\.0 GB, scratch 0\.1 GB, unfinished 0\.0 GB\)/);
}));

test("a pass under way or waiting is kept whole, and so is each pass it is compared with", () => onAServer(({ home, put, pass, tidy, files }) => {
  for (const name of ["written-down", "on-a-command-line", "of-a-dead-one", "old"]) pass(name, 100);
  pass("waiting", 60, { ended: false });
  put("runs/waiting/before", 60, "written-down\n");
  pass("dead", 60, { ended: false });
  put("runs/dead/before", 60, "of-a-dead-one\n");
  writeFileSync(join(home, "at-work"), "foresay-pass-waiting\n");
  // Started by hand, or handed in before `submit` wrote it down: only its command says what it reads.
  put("proc/123/cmdline", 0, ["sh", "dev_loop.sh", "out", "--only", "18100", "--before", `${home}/${OUT}/on-a-command-line`, ""].join("\0"));
  pass("by-hand", 60, { ended: false });      // its command names the folder it writes
  rmSync(join(home, "runs/by-hand"), { recursive: true });
  put("proc/124/cmdline", 0, ["sh", "dev_loop.sh", `${home}/${OUT}/by-hand`, "--full", "why", ""].join("\0"));
  const before = files();
  const ran = tidy("remove");
  assert.equal(ran.status, 0, ran.refused);
  assert.deepEqual(gone(before, files()), [...["dead", "of-a-dead-one", "old"].flatMap(ofPass), ...["written-down", "on-a-command-line"].map(scratchOf)].sort());
}));

test("a file `keep` in any folder of a pass keeps it, and readings another kept pass reads stay", () => onAServer(({ put, pass, tidy, files }) => {
  const kept = { "in-runs": "runs/in-runs", "in-out": `${OUT}/in-out`, "in-home": `${SHARE}/dev-loop-in-home`, "in-readings": `${own("in-readings")}/pass-in-readings` };
  for (const [name, folder] of Object.entries(kept)) {
    pass(name, 100);
    put(`${folder}/keep`, 100, "the base of a ticket\n");
  }
  pass("replay", 10, { readings: `${SHARED}/pass-read-by-a-replay` });
  pass("read-by-a-replay", 100, { readings: `${SHARED}/pass-read-by-a-replay` });      // written last: its readings are the old ones
  const before = files();
  assert.match(tidy("list").said, /keeps the readings of in-home: marked to keep: the base of a ticket\n/);
  tidy("remove");
  assert.deepEqual(gone(before, files()), ["read-by-a-replay", "replay"].map(scratchOf).sort());
}));

test("an unfinished reading older than 24 hours goes, in either home, unless its pass is under way or kept", () => onAServer(({ home, put, pass, tidy, files }) => {
  const unfinished = (readings: string, name: string, hours: number) => {
    const path = `${readings}/unfinished/pass-${name}-20270101T000000Z-7/160.0.1.1/a`;
    put(path, hours);
    const at = new Date(Date.now() - hours * 3_600_000);
    for (const folder of [dirname(path), dirname(dirname(path))]) utimesSync(join(home, folder), at, at);
    return path;
  };
  pass("new", 2);      // kept whole, and its old unfinished reading still goes
  const old = [unfinished(SHARED, "old", 25), unfinished(own("new"), "new", 25)];
  unfinished(SHARED, "young", 23);
  unfinished(SHARED, "marked", 99);
  put("runs/marked/keep");
  pass("open", 30, { ended: false });
  unfinished(own("open"), "open", 25);
  writeFileSync(join(home, "at-work"), "foresay-pass-open\n");
  put(`${OUT}/failed.unfinished/work/a`);
  put(`${OUT}/failed.unfinished/dev-figure.txt`);
  put("runs/failed/ended");      // its age is read from its files
  const before = files();
  tidy("remove");
  assert.deepEqual(gone(before, files()), [...old, scratchOf("new"), `${OUT}/failed.unfinished/work/a`].sort());
}));

test("the readings this server goes on from stay, and a replay's own go with a mark", () => onAServer(({ home, put, pass, tidy, files, ask }) => {
  // Full passes made by hand, their out folders elsewhere: the server names one's readings as the last full pass's, and recordings/current points at another's.
  for (const name of ["1", "2", "3"]) for (const file of ["recordings.json", "160.0.1.1/batches/a"]) put(`${SHARED}/pass-${name}/${file}`);
  put("elsewhere/pass.json", 100, JSON.stringify({ readings: join(home, SHARED, "pass-1") }));
  put(`${SHARE}/dev-loop-last-full.json`, 100, JSON.stringify({ out: join(home, "elsewhere") }));
  mkdirSync(join(home, SHARE, "dev-loop/recordings"), { recursive: true });
  symlinkSync(join(home, SHARED, "pass-2"), join(home, SHARE, "dev-loop/recordings/current"));
  pass("replay", 100, { readings: `${OUT}/replay/replayed` });
  rmSync(join(home, OUT, "replay/replayed"), { recursive: true });
  put(`${OUT}/replay/replayed/160.0.1.1/report.json`);
  const before = files();
  tidy("remove");
  assert.deepEqual(gone(before, files()), [`${OUT}/replay/replayed/160.0.1.1/report.json`, `${OUT}/replay/work/round/held-out`, `${SHARED}/pass-3/160.0.1.1/batches/a`, `${SHARED}/pass-3/recordings.json`]);
  assert.match(ask("recording replay 18100").refused, /its readings were removed on /);
}));

test("a disk with no room for the mark does not stop what frees it", { skip: process.getuid?.() === 0 && "root writes all the same" }, () => onAServer(({ home, pass, tidy }) => {
  pass("old", 100);
  chmodSync(join(home, "runs/old"), 0o500);
  const ran = tidy("remove");
  assert.equal(ran.status, 0, ran.refused);
  assert.equal(existsSync(join(home, own("old"), "pass-old")), false);
  assert.match(ran.said, /could not write down that the readings of old were removed/);
}));

test("nothing outside Foresay's own folders is touched, whatever a pass has linked to", () => onAServer(({ home, put, tidy, files }) => {
  const outside = ["repo/file", "elsewhere/pass-linked/recordings.json", "elsewhere/home/readings/pass-homed/recordings.json", "elsewhere/work/a", ".local/share/other/readings/pass-x/a", "elsewhere/unfinished/a"];
  for (const path of outside) put(path);
  const link = (path: string, to: string) => { mkdirSync(dirname(join(home, path)), { recursive: true }); symlinkSync(join(home, to), join(home, path)); };
  put("runs/linked/ended");
  link(`${own("linked")}/pass-linked`, "elsewhere/pass-linked");
  put("runs/homed/ended");
  link(`${SHARE}/dev-loop-homed`, "elsewhere/home");
  put("runs/old/ended");
  put(`${OUT}/old/pass.json`, 100, "{}");
  link(`${OUT}/old/work`, "elsewhere/work");
  link(`${OUT}/old/only/after`, "elsewhere");
  link(`${SHARED}/unfinished/pass-old-20270101T000000Z-7`, "elsewhere/unfinished");
  link(`${own("old")}/pass-old/inside`, "repo");      // the link goes with its folder, and not what it points to
  utimesSync(join(home, `${own("old")}/pass-old`), 0, 0);
  const before = files();
  const ran = tidy("remove");
  assert.equal(ran.status, 0, ran.refused);
  assert.deepEqual(gone(before, files()), [`${own("old")}/pass-old/inside`]);
  for (const path of outside) assert.equal(existsSync(join(home, path)), true, path);
}));

test("a folder that cannot be removed is said, and the others still go", { skip: process.getuid?.() === 0 && "root removes it all the same" }, () => onAServer(({ home, pass, tidy }) => {
  pass("a-stuck", 100);
  pass("b-old", 100);
  chmodSync(join(home, own("a-stuck"), "pass-a-stuck/160.0.1.1"), 0o500);
  const ran = tidy("remove");
  assert.equal(ran.status, 0, ran.refused);
  assert.match(ran.said, /could not remove \.local\/share\/a11ign\/dev-loop-a-stuck\/readings\/pass-a-stuck: /);
  assert.equal(existsSync(join(home, own("b-old"), "pass-b-old")), false);
}));

test("the runs nobody asked for only list, until a removal was made by hand", () => onAServer(({ home, pass, tidy, files }) => {
  pass("old", 100);
  const before = files();
  const listed = tidy("auto");
  assert.match(listed.said, /would remove 2 folders .*\n.*nothing was removed: the first removal is made by hand/);
  assert.deepEqual(gone(before, files()), []);
  tidy("remove");
  pass("later", 100);
  assert.match(tidy("auto").said, /removed 2 folders and freed/);
  assert.equal(existsSync(join(home, own("later"), "pass-later")), false);
  assert.match(readFileSync(join(home, SHARE, "dev-loop/tidy.log"), "utf8"), /^\d{4}-\d\d-\d\dT[\d:]{8}Z foresay-tidy: /);
}));

test("a --before that names a removed pass is refused at once, with the day, and so is its recording", () => onAServer(({ home, put, pass, ask }) => {
  pass("old", 100);
  put("runs/old/readings-removed", 1, "2027-01-01\n");
  const why = "foresay-gate: the pass old: its readings were removed on 2027-01-01\n";
  // There is no repository here: a submit that got as far as looking for the commit would say so instead.
  assert.deepEqual(ask(`submit two ${"a".repeat(40)} --only 18100 --before old`), { status: 1, said: "", refused: why });
  assert.equal(existsSync(join(home, "runs/two")), false);
  assert.deepEqual(ask("recording old 18100"), { status: 1, said: "", refused: why });
  assert.equal(JSON.parse(ask("status old").said).readingsRemoved, "2027-01-01");
}));

/** The pass's own process, as its unit runs it: `foresay-loop` is a stand-in that says it was run. */
function read(server: Server, env: Record<string, string> = {}) {
  // What foresay-loop does, without its containers.
  writeFileSync(join(server.home, "bin/foresay-loop"), `#!/bin/sh\npython3 ${TIDY} before-pass "$@" || exit\necho the pass was read\n`, { mode: 0o755 });
  mkdirSync(join(server.home, "runs/next"), { recursive: true });
  const { status, stderr } = spawnSync("python3", [GATE, "read", "next", "out"], { encoding: "utf8", env: { HOME: server.home, PATH: `${join(server.home, "bin")}:${process.env["PATH"]}`, FORESAY_GATE_FREE_BYTES: PLENTY, ...env } });
  assert.equal(status, 0, stderr);
  return readFileSync(join(server.home, "runs/next/log"), "utf8");
}

test("the removal runs before a pass begins, and the pass's log says what it removed", () => onAServer((server) => {
  server.pass("old", 100);
  server.tidy("remove");
  server.pass("later", 100);
  assert.match(read(server), /removed 2 folders and freed 0\.0 GB[^\n]*\nthe pass was read\n$/);
  assert.equal(existsSync(join(server.home, own("later"), "pass-later")), false);
}));

test("a pass started by hand is refused a removed --before the same way, and begins nothing", () => onAServer(({ home, put, pass, tidy }) => {
  put("runs/old/readings-removed", 1, "2027-01-01\n");
  pass("other", 100);
  tidy("remove");
  pass("later", 100);
  const ran = tidy(`before-pass out --only 18100 --before ${home}/${OUT}/old`);
  assert.deepEqual([ran.status, ran.said], [2, "foresay-tidy: the pass old: its readings were removed on 2027-01-01\n"]);
  assert.equal(existsSync(join(home, own("later"), "pass-later")), true);
}));

test("a removal that fails says so, and the pass is read all the same", () => onAServer((server) => {
  mkdirSync(join(server.home, SHARE, "dev-loop/tidy-on"), { recursive: true });
  mkdirSync(join(server.home, SHARE, "dev-loop/tidy.lock"), { recursive: true });
  assert.match(read(server), /foresay-tidy: the removal failed: IsADirectoryError.*\nthe pass was read\n$/);
}));

test("no pass begins with less than 30 GB free, and status says so", () => onAServer((server) => {
  assert.doesNotMatch(read(server, { FORESAY_GATE_FREE_BYTES: NONE_LEFT }), /the pass was read/);
  const why = "not begun: 12.0 GB free, and no pass begins with less than 30.0 GB";
  assert.deepEqual(server.ask("status", { FORESAY_GATE_FREE_BYTES: NONE_LEFT }).said.trim().split("\n").map((line) => JSON.parse(line)),
    [{ pass: "next", state: "failed", exit: 75, why }, { disk: "12.0 GB free, and no pass begins with less than 30.0 GB" }]);
  assert.equal(server.ask("status").said.includes("disk"), false);
}));

test("a pass is asked to be kept, and released", () => onAServer((server) => {
  server.pass("old", 100);
  assert.equal(JSON.parse(server.ask("keep old 'the base of A11-1'").said).keep, "the base of A11-1");
  assert.match(server.tidy("list").said, /keeps the readings of old: marked to keep: the base of A11-1\n/);
  assert.equal(JSON.parse(server.ask("release old").said).keep, undefined);
  assert.match(server.ask("release old").refused, /was not asked to be kept/);
  assert.match(server.ask("keep old ''").refused, /say keep <name> <why>/);
  assert.match(server.ask("keep none why").refused, /there is no pass none/);
}));

test("the playbook lists with nothing installed, and changes nothing until asked to remove", { skip }, () => onAServer(({ home, pass, files }) => {
  pass("old", 100);
  const [play] = parse(readFileSync(join(ANSIBLE, "compute-tidy.yml"), "utf8"));
  const tasks = play.tasks.map((task: Record<string, unknown>) => ({ ...task, become_user: undefined, environment: task["environment"] ? { HOME: home, FORESAY_GATE_FREE_BYTES: PLENTY } : undefined }));
  const script = tasks.find((task: Record<string, unknown>) => task["ansible.builtin.script"])["ansible.builtin.script"];
  script.cmd = script.cmd.replace("compute/files", join(ANSIBLE, "compute/files"));
  writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, vars: play.vars, tasks }]));
  const played = (...extra: string[]) => spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml", ...extra], { cwd: home, encoding: "utf8", env: { ...process.env, ANSIBLE_NOCOLOR: "1", ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
  const ofServer = () => files().filter((path) => path.startsWith("runs/") || path.startsWith(SHARE));
  const before = ofServer();
  const listed = played();
  assert.equal(listed.status, 0, listed.stdout + listed.stderr);
  assert.match(listed.stdout, /would remove 2 folders/);
  assert.deepEqual(ofServer(), before);
  assert.notEqual(played("-e", "foresay_tidy=auto").status, 0);
  const removed = played("-e", "foresay_tidy=remove");
  assert.equal(removed.status, 0, removed.stdout + removed.stderr);
  assert.equal(existsSync(join(home, own("old"), "pass-old")), false);
}));

test("the server is given the removal before the gate that imports it, and runs it once a day", () => {
  const [play] = parse(readFileSync(join(ANSIBLE, "compute-server.yml"), "utf8"));
  const names = play.tasks.map(({ name }: { name: string }) => name);
  const task = (name: string) => play.tasks[names.indexOf(name)];
  const installed = task("What is removed of old passes")["ansible.builtin.copy"];
  assert.deepEqual([installed.dest, installed.mode], ["/usr/local/bin/foresay_tidy.py", "0755"]);
  assert.ok(names.indexOf("What is removed of old passes") < Math.min(names.indexOf("The command that starts a pass"), names.indexOf("What another computer may ask of Foresay here")));
  const [service, timer] = task("The daily removal of old passes").loop;
  assert.match(service.content, new RegExp(`User=foresay\\nExecStart=${installed.dest} auto\\n`));
  assert.match(timer.content, /OnCalendar=daily\nPersistent=true\n/);
  assert.equal(task("The daily removal is on")["ansible.builtin.systemd_service"].name, timer.unit);
});
