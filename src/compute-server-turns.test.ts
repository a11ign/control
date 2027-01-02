/**
 * WHICH PASS'S COPIES THE COMPUTE SERVER TAKES FIRST (A11-1295): the label each copy is made with, the order a pass is handed in with, and what `status` says of the passes under way. The gate and the command
 * that makes a copy are run as the server runs them, over a home of the test's, with stand-ins for `k3s`, `systemd-run` and `systemctl` that write down what they are given.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sandboxGitEnv } from "./git-safe-env.ts";

const FILES = resolve(import.meta.dirname, "../ansible/compute/files");
const GATE = join(FILES, "foresay-gate.py");
const TURNS = join(FILES, "foresay_turns.py");
const JOB = JSON.stringify({ apiVersion: "batch/v1", kind: "Job", metadata: { name: "foresay-copy-1", labels: { app: "foresay-copy" } }, spec: {} });
const QUEUE_LABEL = "kueue.x-k8s.io/priority-class";

function inAFolder(look: (home: string) => void) {
  const home = mkdtempSync(join(tmpdir(), "foresay-turns-"));
  try {
    mkdirSync(join(home, "bin"));
    // Writes down its words, its stdin and the key it was given; answers what `jobs` holds, and ends as `ends` says.
    writeFileSync(join(home, "bin/k3s"), `#!/bin/sh
echo "$*" >> "$HOME/k3s-words"
echo "$KUBECONFIG" > "$HOME/k3s-key"
case "$*" in *"create -f -") cat >> "$HOME/k3s-made"; echo >> "$HOME/k3s-made" ;; *"get jobs"*) cat "$HOME/jobs" 2>/dev/null || { echo refused >&2; exit 1; } ;; esac
[ ! -f "$HOME/ends" ] || exit "$(cat "$HOME/ends")"
`, { mode: 0o755 });
    look(home);
  } finally { rmSync(home, { recursive: true, force: true }); }
}

const environment = (home: string, more: Record<string, string> = {}) => ({ ...sandboxGitEnv(), HOME: home, PATH: `${join(home, "bin")}:${process.env["PATH"]}`, ...more });

/** A copy made through the command, and the labels the cluster was given for it. */
function madeWith(home: string, env: Record<string, string>) {
  rmSync(join(home, "k3s-made"), { force: true });
  const ran = spawnSync("python3", [TURNS, "kubectl", "create", "-f", "-"], { input: JOB, encoding: "utf8", env: environment(home, env) });
  assert.equal(ran.status, 0, ran.stderr);
  return { labels: JSON.parse(readFileSync(join(home, "k3s-made"), "utf8")).metadata.labels as Record<string, string>, said: ran.stderr };
}

test("each copy a pass makes has the class of its order and the pass's name, a later one too, and a usual one no class", () => inAFolder((home) => {
  for (const [order, priority] of [["first", "foresay-first"], ["last", "foresay-last"], ["usual", undefined]] as const) {
    const env = { FORESAY_COPY_ORDER: order, FORESAY_PASS: "one" };
    for (const copy of [madeWith(home, env), madeWith(home, env)]) {
      assert.deepEqual(copy.labels, { app: "foresay-copy", "foresay-pass": "one", ...(priority && { [QUEUE_LABEL]: priority }) }, order);
    }
  }
  assert.equal(madeWith(home, { FORESAY_COPY_ORDER: "usual", FORESAY_PASS: "one-" }).labels["foresay-pass"], "one-.end");
  const unknown = madeWith(home, { FORESAY_COPY_ORDER: "soonest" });
  assert.deepEqual(unknown.labels, { app: "foresay-copy" });
  assert.match(unknown.said, /'soonest' is no order/);
}));

test("with no order a production exam's copies are first, and another set's are not", () => inAFolder((home) => {
  assert.equal(madeWith(home, { EXAM: "production-exam-9" }).labels[QUEUE_LABEL], "foresay-first");
  assert.equal(madeWith(home, { EXAM: "wide-set-1" }).labels[QUEUE_LABEL], undefined);
  assert.equal(madeWith(home, { EXAM: "production-exam-9", FORESAY_COPY_ORDER: "last" }).labels[QUEUE_LABEL], "foresay-last");
}));

test("every other call, and what is no Job, is handed on as it came, with its status", () => inAFolder((home) => {
  writeFileSync(join(home, "ends"), "3");
  const asked = spawnSync("python3", [TURNS, "kubectl", "delete", "job", "a", "--wait=false"], { env: environment(home, { FORESAY_COPY_ORDER: "first" }) });
  const made = spawnSync("python3", [TURNS, "kubectl", "create", "-f", "-"], { input: "kind: Job", env: environment(home) });
  assert.deepEqual([asked.status, made.status], [3, 3]);
  assert.equal(readFileSync(join(home, "k3s-words"), "utf8"), "kubectl delete job a --wait=false\nkubectl create -f -\n");
  assert.equal(readFileSync(join(home, "k3s-made"), "utf8"), "kind: Job\n");
}));

type Server = { home: string; main: string; other: string; submit: (name: string, more: string, commit?: string) => { status: number | null; refused: string }; order: (name: string) => [string, string]; status: (name?: string) => { lines: Record<string, unknown>[]; said: string; status: number | null } };

/** A server with two commits of Foresay. A pass that is handed in stays under way: `systemd-run` only writes down its unit, and `systemctl` calls every unit active but those named in `gone`. */
const onAServer = (look: (server: Server) => void) => inAFolder((home) => {
  const git = (folder: string, ...words: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...words], { cwd: join(home, folder), encoding: "utf8", env: sandboxGitEnv() }).trim();
  mkdirSync(join(home, "origin"));
  git("origin", "init", "-q", "-b", "main");
  const commit = (text: string) => { writeFileSync(join(home, "origin/version"), `${text}\n`); git("origin", "add", "."); git("origin", "commit", "-qm", text); return git("origin", "rev-parse", "HEAD"); };
  const [main, other] = [commit("one"), commit("two")];
  execFileSync("git", ["clone", "-q", join(home, "origin"), join(home, "repo")], { env: sandboxGitEnv() });
  writeFileSync(join(home, "bin/systemd-run"), '#!/bin/sh\necho "$*" >> "$HOME/units"\n', { mode: 0o755 });
  writeFileSync(join(home, "bin/systemctl"), '#!/bin/sh\nshift 2\nfor unit; do grep -qx "$unit" "$HOME/gone" 2>/dev/null && echo inactive || echo active; done\n', { mode: 0o755 });
  const ask = (asked: string) => spawnSync("python3", [GATE], { encoding: "utf8", env: environment(home, { SSH_ORIGINAL_COMMAND: asked, FORESAY_GATE_FREE_BYTES: "100000000000" }) });
  look({
    home, main, other,
    submit: (name, more, commit = main) => { const ran = ask(`submit ${name} ${commit} ${more}`); return { status: ran.status, refused: ran.stderr }; },
    order: (name) => { const found = JSON.parse(readFileSync(join(home, "runs", name, "order.json"), "utf8")); return [found.order, found.because]; },
    status: (name = "") => { const ran = ask(`status ${name}`); return { lines: ran.stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)), said: ran.stderr, status: ran.status }; },
  });
});

const end = (home: string, name: string, how: number) => writeFileSync(join(home, "runs", name, "ended"), `${how}\n`);

test("a pass's order is handed to its unit with its name, and --first puts it ahead", () => onAServer(({ home, submit, order }) => {
  submit("full", '--full "a named batch"');
  submit("some", "--only 18100 --before full");
  submit("urgent", '--only 18101 --before full --first "the proof"');
  submit("beside", '--full why --also wide-set-1 --first "now"');
  assert.deepEqual([order("full"), order("some"), order("urgent"), order("beside")], [["first", "a full pass"], ["usual", "a reading of some pages"], ["first", "the proof"], ["first", "now"]]);
  const units = readFileSync(join(home, "units"), "utf8").split("\n");
  assert.match(units[1]!, /--setenv=FORESAY_COPY_ORDER=usual --setenv=FORESAY_PASS=some --/);
  assert.match(units[2]!, /--setenv=FORESAY_COPY_ORDER=first --setenv=FORESAY_PASS=urgent --/);
  assert.doesNotMatch(units[2]!, /--first|the proof/);
}));

test("a reading of the same commit and pages as one under way or ended well is last, unless it is asked first", () => onAServer(({ home, other, submit, order }) => {
  submit("base", '--full "a batch"');
  submit("a", "--only 18101,18100 --before base");
  submit("b", "--only 18100,18101 --before base");
  assert.deepEqual(order("b"), ["last", "the same commit and pages as a"]);
  submit("c", "--full again");
  assert.deepEqual(order("c"), ["last", "the same commit and pages as base"]);
  submit("set", "--full why --also wide-set-1");
  assert.equal(order("set")[0], "first", "other pages are no repeat");
  submit("newer", "--full why", other);
  assert.equal(order("newer")[0], "first", "another commit is no repeat");
  end(home, "a", 0);
  end(home, "b", 0);
  submit("d", '--only 18100,18101 --before base --first "wanted now"');
  assert.deepEqual(order("d"), ["first", "wanted now"]);
}));

test("a pass that failed, is gone without an end, or whose readings were removed is repeated by nothing", () => onAServer(({ home, submit, order }) => {
  submit("base", "--full why");
  submit("failed", "--only 18100 --before base");
  end(home, "failed", 1);
  submit("again", "--only 18100 --before base");
  assert.equal(order("again")[0], "usual");
  end(home, "again", 0);
  writeFileSync(join(home, "runs/again/readings-removed"), "2027-01-02\n");
  submit("gone", "--only 18100 --before base");
  assert.equal(order("gone")[0], "usual");
  writeFileSync(join(home, "gone"), "foresay-pass-gone\n");
  submit("soon", "--only 18100 --before base");
  assert.equal(order("soon")[0], "last", "a unit may be a moment from starting");
  rmSync(join(home, "runs/soon"), { recursive: true });
  utimesSync(join(home, "runs/gone/order.json"), new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
  submit("after", "--only 18100 --before base");
  assert.equal(order("after")[0], "usual");
}));

test("--first without a reason, with a blank one, or not at the end is refused and leaves no folder", () => onAServer(({ home, submit }) => {
  for (const [more, why] of [["--full why --first", /say --full/], ['--full why --first " "', /say --first <why>/], ['--first "now" --full why', /say --full/], [`--full why --first "${"x".repeat(201)}"`, /200 characters/]] as const) {
    const { status, refused } = submit("one", more);
    assert.equal(status, 1, more);
    assert.match(refused, why, more);
  }
  assert.equal(existsSync(join(home, "runs/one")), false);
}));

type Page = { state?: string; known: number | null; started?: number };
/** The queue of one build of a pass that has listed its pages, and the folder that says it has had its turn. */
function listed(home: string, name: string, pages: Page[]) {
  const loopHome = join(home, `.local/share/a11ign/dev-loop-${name}`);
  mkdirSync(loopHome, { recursive: true });
  mkdirSync(join(home, `.local/share/a11ign/dev-loop/out/${name}.unfinished`), { recursive: true });
  writeFileSync(join(loopHome, "queue-160.json"), JSON.stringify({ pages: Object.fromEntries(pages.map((page, at) => [`page-${at}`, { state: "pending", ...page }])) }));
}
const copy = (pass: string, suspend: boolean, done = "", started = 0) => ({ metadata: { labels: { "foresay-pass": pass } }, spec: { suspend }, status: { ...(started && { startTime: new Date(started).toISOString() }), ...(done && { conditions: [{ type: done, status: "True" }] }) } });
const secondsAway = (utc: unknown, from: number) => (Date.parse(String(utc)) - from) / 1000;
const near = (got: number, wanted: number) => assert.ok(Math.abs(got - wanted) <= 5, `${got} s, wanted about ${wanted} s`);

test("status counts each pass's copies that run and wait", () => onAServer(({ home, submit, status }) => {
  submit("full", "--full why");
  submit("some", "--only 18100 --before full");
  writeFileSync(join(home, "jobs"), JSON.stringify({ items: [copy("full", false), copy("full", false), copy("full", true), copy("full", false, "Complete"), copy("some", true), copy("some", false, "Failed")] }));
  const { lines } = status();
  assert.deepEqual(lines.map((line) => [line["pass"], line["order"], line["orderBecause"], line["copiesRunning"], line["copiesWaiting"]]), [["full", "first", "a full pass", 2, 1], ["some", "usual", "a reading of some pages", 0, 1]]);
  assert.equal(readFileSync(join(home, "k3s-words"), "utf8"), "kubectl get jobs -n foresay -o json\n", "one question for the whole answer");
  assert.equal(readFileSync(join(home, "k3s-key"), "utf8"), `${home}/.kube/config\n`);
}));

test("status says when each pass should end: a better order's work is ahead, and of its own order no more than its own", () => onAServer(({ home, submit, status }) => {
  submit("full", "--full why");
  submit("u1", "--only 18100 --before full");
  submit("u2", "--only 18101 --before full");
  end(home, "full", 0);
  submit("big", '--only 18102 --before full --first "ahead"');
  const now = Date.now();
  writeFileSync(join(home, "jobs"), JSON.stringify({ items: [copy("u1", false, "", now - 200_000)] }));
  listed(home, "big", Array.from({ length: 48 }, () => ({ known: 100 })));      // 4800 s of work, 200 s on 24 copies
  listed(home, "u1", [{ known: 240 }, { known: null }, { state: "taken", known: 240, started: now / 1000 - 200 }, { state: "kept", known: 240 }]);      // 520 s
  listed(home, "u2", Array.from({ length: 100 }, () => ({ known: 240 })));      // 24000 s
  mkdirSync(join(home, ".local/share/a11ign"), { recursive: true });
  writeFileSync(join(home, ".local/share/a11ign/dev-loop-page-times.json"), JSON.stringify({ builds: {}, rest: { only: 30 } }));
  const ends = Object.fromEntries(status().lines.map((line) => [line["pass"], secondsAway(line["shouldEnd"], now)]));
  near(ends["big"]!, 230);      // nothing ahead of it
  near(ends["u1"]!, 270);      // (520 + 4800 + 520) / 24 is under its longest page, 240, and the rest
  near(ends["u2"]!, (24000 + 4800 + 520) / 24 + 30);
}));

test("a taken page whose copy waits for room has all its time still ahead of it", () => onAServer(({ home, submit, status }) => {
  submit("one", "--full why");
  const now = Date.now();
  listed(home, "one", [{ state: "taken", known: 300, started: now / 1000 - 1000 }, { state: "taken", known: 400, started: now / 1000 - 900 }]);
  writeFileSync(join(home, "jobs"), JSON.stringify({ items: [copy("one", true), copy("one", true)] }));
  near(secondsAway(status("one").lines[0]!["shouldEnd"], now), 460);      // neither has run
  writeFileSync(join(home, "jobs"), JSON.stringify({ items: [copy("one", false, "", now - 250_000), copy("one", true)] }));
  near(secondsAway(status("one").lines[0]!["shouldEnd"], now), 460);      // the longer-taken one has 50 s left, the other all 400
  writeFileSync(join(home, "jobs"), JSON.stringify({ items: [copy("one", false, "", now - 250_000), copy("one", false, "", now - 390_000)] }));
  near(secondsAway(status("one").lines[0]!["shouldEnd"], now), 60 + 150);
  rmSync(join(home, "jobs"));
  near(secondsAway(status("one").lines[0]!["shouldEnd"], now), 60);      // no cluster: from when each was taken
}));

/** What `foresay-loop` does for a pass that the gate did not hand in: the process `pid` is written down with its words. */
function startedByHand(home: string, pid: number, words: string[], env: Record<string, string> = {}) {
  const ran = spawnSync("python3", [TURNS, "by-hand", String(pid), ...words], { encoding: "utf8", env: environment(home, env) });
  assert.equal(ran.status, 0, ran.stderr);
}
/** The queue of a pass started by hand, in the home that such passes share. */
function listedInTheSharedHome(home: string, pages: Page[]) {
  const shared = join(home, ".local/share/a11ign/dev-loop");
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, "queue-160.json"), JSON.stringify({ pages: Object.fromEntries(pages.map((page, at) => [`page-${at}`, { state: "pending", ...page }])) }));
  return join(shared, "queue-160.json");
}

test("a pass started by hand is listed with its copies and its end, and its work is ahead of a pass it is better than", () => onAServer(({ home, submit, status }) => {
  const name = `hand.${process.pid}`;
  startedByHand(home, process.pid, [join(home, "out/by-hand-one"), "--full", "why"], { FORESAY_COPY_ORDER: "first" });
  writeFileSync(join(home, "jobs"), JSON.stringify({ items: [copy(name, true), copy(name, false)] }));
  listedInTheSharedHome(home, Array.from({ length: 48 }, () => ({ known: 100 })));      // 4800 s of work
  submit("usual", "--full why");
  rmSync(join(home, "runs/usual/order.json"));
  writeFileSync(join(home, "runs/usual/order.json"), JSON.stringify({ commit: "", pages: "--only 1", order: "usual", because: "some pages" }));
  listed(home, "usual", [{ known: 480 }]);
  mkdirSync(join(home, ".local/share/a11ign"), { recursive: true });
  writeFileSync(join(home, ".local/share/a11ign/dev-loop-page-times.json"), JSON.stringify({ builds: {}, rest: { full: 200, only: 30 } }));
  const now = Date.now();
  const [usual, hand] = status().lines;
  assert.deepEqual([hand!["pass"], hand!["state"], hand!["startedByHand"], hand!["order"], hand!["orderBecause"], hand!["copiesRunning"], hand!["copiesWaiting"]], [name, "under way", "by-hand-one", "first", "started by hand", 1, 1]);
  near(secondsAway(hand!["shouldEnd"], now), 4800 / 24 + 200);      // a full pass's rest
  near(secondsAway(usual!["shouldEnd"], now), 480 + 30);      // its longest page
  listed(home, "usual", Array.from({ length: 48 }, () => ({ known: 100 })));
  near(secondsAway(status("usual").lines[0]!["shouldEnd"], now), (4800 + 4800) / 24 + 30);
  assert.equal(status("usual").lines.length, 1);
}));

test("a pass started by hand does not take the queue an earlier one left in the shared home for its own", () => onAServer(({ home, status }) => {
  const queue = listedInTheSharedHome(home, [{ known: 100 }]);
  utimesSync(queue, new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
  startedByHand(home, process.pid, ["out", "--only", "18100"]);
  const [line] = status().lines;
  assert.deepEqual([line!["order"], line!["endNotKnown"]], ["usual", "it is building: its pages are not listed yet"]);
}));

test("a pass started by hand is listed no longer once its process is gone, also where another has its number, and a scoring is none", () => onAServer(({ home, status }) => {
  const noted = join(home, ".local/share/a11ign/dev-loop/by-hand");
  startedByHand(home, spawnSync("true").pid!, ["out"]);
  startedByHand(home, process.pid, ["out", "--score-only", "readings", "devtools-macos"]);
  assert.deepEqual(status().lines, []);
  startedByHand(home, process.pid, ["out"]);
  const file = join(noted, `${process.pid}.json`);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), began: "1" }));
  assert.deepEqual(status().lines, []);
  assert.equal(existsSync(file), false);
}));

test("the worst pages of two other --before passes are not the same pages", () => onAServer(({ submit, order }) => {
  submit("a", "--full why");
  submit("b", "--full why --also wide-set-1");
  submit("one", "--only worst:20 --before a");
  submit("two", "--only worst:20 --before b");
  submit("three", "--only worst:20 --before a");
  assert.deepEqual([order("two")[0], order("three")], ["usual", ["last", "the same commit and pages as one"]]);
}));

test("a pass alone ends after its longest page at the soonest, and 60 s are the rest where none was timed", () => onAServer(({ home, submit, status }) => {
  writeFileSync(join(home, "jobs"), '{"items": []}');
  submit("one", "--full why");
  listed(home, "one", [{ known: 500 }, { known: 10 }]);
  near(secondsAway(status("one").lines[0]!["shouldEnd"], Date.now()), 560);
}));

test("before its pages are listed a pass says that its end is not known, and why; a finished pass and an old one say no more than before", () => onAServer(({ home, submit, status }) => {
  writeFileSync(join(home, "jobs"), '{"items": []}');
  submit("base", "--full why");
  submit("change", "--only 18100 --before base");
  mkdirSync(join(home, "runs/old"));
  assert.deepEqual(status().lines.map((line) => [line["pass"], line["endNotKnown"] ?? line["order"]]), [["base", "it waits for its turn"], ["change", "it waits for the pass base"], ["old", undefined]]);
  mkdirSync(join(home, ".local/share/a11ign/dev-loop/out/base"), { recursive: true });
  assert.equal(status("base").lines[0]!["endNotKnown"], "it is building: its pages are not listed yet");
  listed(home, "base", [{ known: null }]);
  assert.equal(status("base").lines[0]!["endNotKnown"], "no page of it has a time");
  writeFileSync(join(home, "gone"), "foresay-pass-base\n");
  assert.equal(status("base").lines[0]!["endNotKnown"], "its unit is gone without an end");
  assert.deepEqual(status("old").lines, [{ pass: "old", state: "under way" }]);
  end(home, "base", 0);
  assert.deepEqual(status("base").lines, [{ pass: "base", state: "done", exit: 0 }]);
}));

test("a cluster that fails or a queue that cannot be read leaves out only those fields, says so, and status ends well", () => onAServer(({ home, submit, status }) => {
  submit("one", "--full why");
  listed(home, "one", [{ known: 100 }]);
  const noCluster = status();
  assert.deepEqual([noCluster.status, Object.keys(noCluster.lines[0]!)], [0, ["pass", "state", "order", "orderBecause", "shouldEnd"]]);
  assert.match(noCluster.said, /the cluster does not say which copies run and wait/);
  writeFileSync(join(home, "jobs"), '{"items": []}');
  writeFileSync(join(home, ".local/share/a11ign/dev-loop-one/queue-160.json"), "{");
  const noQueue = status();
  assert.deepEqual([noQueue.status, Object.keys(noQueue.lines[0]!)], [0, ["pass", "state", "order", "orderBecause", "copiesRunning", "copiesWaiting"]]);
  assert.match(noQueue.said, /queue-160\.json cannot be read/);
}));
