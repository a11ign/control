/**
 * A11-1072: the put-back's bookkeeping over a connection that drops, and `--record-put-back`, which does it for a run already finished.
 * Nothing here reaches a control plane: the trial file is a string that the stand-in `ssh` reads and writes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { RECORD_PUT_BACK_COMMAND, putBackRecords, recordPutBack } from "./fleet-put-back.ts";
import { deployDescription } from "./fleet-play-unit.ts";

const STARTED = "2026-12-25T02:30:00.000Z";
const INVOCATION = "a".repeat(32);

const record = (box: string, startedAt = "2026-12-24T00:00:00.000Z") =>
  ({ box, owner: "A11-958", release: "@a11ign/nvda-worker@0.19.0", code: "d1c98aa032198754", core: "7".repeat(40), startedAt });

const report = (box: string) => `ok: [${box}] => { "msg": "${box} at abc serving aaaa (expected aaaa)" }\n`;
const recap = (box: string, failed = 0) => `${box} : ok=12 changed=3 unreachable=0 failed=${failed}\n`;
const BOTH = ["a11y-worker-7", "a11y-worker-9"];
const logOf = ({ read = BOTH, recapped = read, failed = [] }: { read?: string[]; recapped?: string[]; failed?: string[] } = {}) =>
  `PLAY [Deploy the worker code to the fleet] ***\n${read.map(report).join("")}PLAY RECAP ****\n`
  + recapped.map((box) => recap(box)).join("") + failed.map((box) => recap(box, 1)).join("");

const unit = ({ active = "active", sub = "exited", invocation = INVOCATION, description = deployDescription({ trial: false, startedAt: STARTED }) } = {}) =>
  `InvocationID=${invocation}\nActiveState=${active}\nSubState=${sub}\nExecMainStatus=0\nExecMainStartTimestamp=x\nDescription=${description}\n`;

const dropped = () => Object.assign(new Error("ssh -i /root/.ssh/a11y_pve_key"), { status: 255, stderr: "Connection closed\n" });

type Kind = "unit" | "journal" | "read" | "write" | "drift";
const kindOf = (command: string): Kind => {
  if (command.startsWith("systemctl show")) return "unit";
  if (command.startsWith("journalctl")) return "journal";
  if (command.startsWith("if ")) return "read";
  if (command.includes("trials.json")) return "write";
  return "drift";
};

const noDrop: (kind: Kind, ask: number) => boolean = () => false;

/** The control plane: what it holds, which asks it drops (counted per kind, from 1), and whether a dropped write still landed. */
function plane({ records = [record("a11y-worker-7"), record("a11y-worker-9")] as object[] | string, state = unit(), log = logOf(),
  drop = noDrop, landsAnyway = false } = {}) {
  let file = typeof records === "string" ? records : JSON.stringify(records);
  const asks: Kind[] = [];
  const commands: string[] = [];
  const apply = (command: string) => { file = Buffer.from(command.match(/echo (\S+) \| base64 -d/)![1]!, "base64").toString("utf8"); };
  return {
    asks,
    commands,
    records: () => JSON.parse(file).map((entry: { box: string }) => entry.box),
    file: () => file,
    ssh: (command: string): string => {
      const kind = kindOf(command);
      asks.push(kind);
      commands.push(command);
      if (drop(kind, asks.filter((asked) => asked === kind).length)) {
        if (kind === "write" && landsAnyway) apply(command);
        throw dropped();
      }
      if (kind === "write") apply(command);
      // A drift answer that is no record: the re-take says so and changes nothing, which is all these tests need of it.
      return { unit: state, journal: log, read: file, write: "", drift: "no record" }[kind];
    },
  };
}

async function observed<T>(run: () => Promise<T>) {
  const written: string[] = [];
  const real = { out: process.stdout.write, err: process.stderr.write };
  const keep = ((chunk: unknown) => { written.push(String(chunk)); return true; }) as typeof process.stdout.write;
  process.stdout.write = keep;
  process.stderr.write = keep;
  try {
    return { result: await run(), out: written.join("") };
  } finally {
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
}

/** A clock that only `wait` moves. */
function clock() {
  let at = 0;
  return { now: () => at, wait: async (ms: number) => { at += ms; }, at: () => at };
}

const putBack = (control: ReturnType<typeof plane>, log = logOf(), time = clock()) =>
  observed(() => putBackRecords({ log, startedAt: STARTED }, control.ssh, time));
const flag = (control: ReturnType<typeof plane>, argv = ["--playbook=deploy.yml", "--record-put-back"], time = clock()) =>
  observed(() => recordPutBack(argv, control.ssh, time));

test("A11-1072: a dropped read and a dropped write are tried again, as one piece", async () => {
  for (const at of ["read", "write"] as const) {
    const control = plane({ drop: (kind, ask) => kind === at && ask === 1 });
    const { result, out } = await putBack(control);
    assert.equal(result, true, out);
    assert.deepEqual(control.records(), [], at);
    assert.deepEqual(control.asks.filter((kind) => kind !== "drift"), at === "read" ? ["read", "read", "write"] : ["read", "write", "read", "write"]);
  }
});

test("A11-1072: a write that landed but lost its answer still reports the boxes cleared", async () => {
  const control = plane({ drop: (kind, ask) => kind === "write" && ask === 1, landsAnyway: true });
  const { result, out } = await putBack(control);
  assert.equal(result, true);
  assert.match(out, /trial put back: a11y-worker-7, a11y-worker-9 read back/);
});

test("A11-1072: after 2 minutes without an answer the records are NOT confirmed, and the command to record them is given", async () => {
  const time = clock();
  const control = plane({ drop: (kind) => kind === "read" });
  const { result, out } = await putBack(control, logOf({ read: ["a11y-worker-7"], recapped: ["a11y-worker-7", "a11y-worker-9"] }), time);
  assert.equal(result, false);
  assert.equal(time.at(), 120_000);
  assert.match(out, /NOT read back: a11y-worker-9/);
  assert.match(out, /NOT confirmed as written.*Connection closed/);
  assert.ok(out.includes(RECORD_PUT_BACK_COMMAND));
  assert.doesNotMatch(out, /a11y_pve_key/);
});

test("A11-1072: a record newer than the run stays; one as old as the run is cleared", async () => {
  const control = plane({ records: [record("a11y-worker-7", "2026-12-25T02:30:00.001Z"), record("a11y-worker-9", STARTED)] });
  const { out } = await putBack(control);
  assert.deepEqual(control.records(), ["a11y-worker-7"]);
  assert.match(out, /trial put back: a11y-worker-9 read back/);
  assert.match(out, /trial record kept: a11y-worker-7 booked after this run started/);
});

test("A11-1072: --record-put-back reads the finished run's own journal, clears its boxes, and may be run again", async () => {
  const control = plane();
  const first = await flag(control);
  assert.equal(first.result, 0, first.out);
  assert.deepEqual(control.records(), []);
  assert.deepEqual(control.asks, ["unit", "journal", "read", "write", "drift"], "reads, the records write and the drift re-take, and no other command");
  assert.match(control.commands[1]!, new RegExp(`^journalctl _SYSTEMD_INVOCATION_ID=${INVOCATION} `));
  assert.match(control.commands[4]!, /systemctl start a11y-fleet-drift\.service/);
  const again = await flag(control);
  assert.equal(again.result, 0, again.out);
  assert.doesNotMatch(first.out, /trial record kept/);
  assert.doesNotMatch(again.out, /trial record kept|trial put back/, "nothing was left to clear, so nothing is said to be cleared");
  assert.equal(control.asks.filter((kind) => kind === "write").length, 1);
});

test("A11-1072: a dropped state or journal read of --record-put-back is asked again", async () => {
  for (const at of ["unit", "journal"] as const) {
    const control = plane({ drop: (kind, ask) => kind === at && ask === 1 });
    assert.equal((await flag(control)).result, 0);
    assert.deepEqual(control.records(), [], at);
  }
});

test("A11-1072: each refusal of --record-put-back exits 2 and writes nothing", async () => {
  const refusals: [string, RegExp][] = [
    [unit({ sub: "running" }), /still running\. Run this again once it has ended/],
    [unit({ active: "deactivating", sub: "stop-sigterm" }), /still running/],
    ["", /state could not be read/],
    [unit({ invocation: "", active: "inactive", sub: "dead" }), /no finished run/],
    [unit({ invocation: "not-an-id" }), /no finished run/],
    [unit({ description: deployDescription({ trial: true, startedAt: STARTED }) }), /was a trial/],
    [unit({ description: "/usr/bin/ansible-playbook deploy.yml" }), /does not say whether/],
  ];
  for (const [state, why] of refusals) {
    const control = plane({ state });
    const { result, out } = await flag(control);
    assert.equal(result, 2, state);
    assert.match(out, why);
    assert.match(out, /Nothing was changed/);
    assert.deepEqual(control.asks, ["unit"], state);
  }
});

test("A11-1072: --record-put-back stands alone", async () => {
  for (const extra of ["--limit=", "--limit=a11y-worker-7;reboot", "--ref=main", "--playbook=sleep.yml", "--apply"]) {
    const control = plane();
    const { result, out } = await flag(control, ["--playbook=deploy.yml", "--record-put-back", extra]);
    assert.equal(result, 2, extra);
    assert.ok(out.includes(extra), out);
    assert.deepEqual(control.asks, [], extra);
  }
  // pnpm passes its own separator through.
  assert.equal((await flag(plane(), ["--playbook=deploy.yml", "--", "--record-put-back"])).result, 0);
});

test("A11-1072: a partial run clears only the boxes read back and exits 1", async () => {
  const control = plane({ log: logOf({ read: ["a11y-worker-7"], failed: ["a11y-worker-9"] }) });
  const { result, out } = await flag(control);
  assert.equal(result, 1);
  assert.deepEqual(control.records(), ["a11y-worker-9"]);
  assert.match(out, /NOT read back: a11y-worker-9.*Trial records kept: a11y-worker-9/);
});

test("A11-1072: a box not read back exits 1 also when it holds no record", async () => {
  const control = plane({ records: [], log: logOf({ read: ["a11y-worker-7"], recapped: ["a11y-worker-7", "a11y-worker-9"] }) });
  assert.equal((await flag(control)).result, 1);
});

test("A11-1072: no PLAY RECAP, an unreadable trial file and a control plane that cannot be asked each exit 1", async () => {
  const cut = plane({ log: report("a11y-worker-7") });
  const noRecap = await flag(cut);
  assert.equal(noRecap.result, 1);
  assert.match(noRecap.out, /no PLAY RECAP/);
  assert.deepEqual(cut.asks, ["unit", "journal"]);

  const broken = plane({ records: "{oops" });
  const unreadable = await flag(broken);
  assert.equal(unreadable.result, 1);
  assert.match(unreadable.out, /NOT clearing trial records/);
  assert.equal(broken.file(), "{oops");

  for (const drop of [(kind: Kind) => kind === "unit", (kind: Kind) => kind === "read"]) {
    const silent = plane({ drop });
    const { result, out } = await flag(silent);
    assert.equal(result, 1, out);
    assert.match(out, /asking the control plane failed \(Connection closed\)|NOT confirmed/);
    assert.equal(silent.asks.includes("write"), false);
    assert.doesNotMatch(out, /a11y_pve_key/);
  }
});

test("A11-1072: a write that fails for any other reason still names the boxes not read back, with their kept records, and is not retried", async () => {
  const control = plane();
  const log = logOf({ read: ["a11y-worker-7"], recapped: ["a11y-worker-7", "a11y-worker-9"] });
  const full = (command: string) => {
    if (kindOf(command) === "write") throw Object.assign(new Error("ssh"), { status: 1, stderr: "No space left on device\n" });
    return control.ssh(command);
  };
  const { out } = await observed(() => assert.rejects(putBackRecords({ log, startedAt: STARTED }, full, clock())));
  assert.equal(out.match(/NOT read back: a11y-worker-9.*Trial records kept: a11y-worker-9/g)?.length, 1, out);
});

test("A11-1072: records read but never written still name the kept record of a box not read back, once", async () => {
  const control = plane({ drop: (kind) => kind === "write" });
  const log = logOf({ read: ["a11y-worker-7"], recapped: ["a11y-worker-7", "a11y-worker-9"] });
  const { out } = await putBack(control, log);
  assert.equal(out.match(/Trial records kept: a11y-worker-9/g)?.length, 1, out);
});

test("A11-1072: the unit is asked for its description, and every read and write has a 60 s limit with its stderr kept", async () => {
  const control = plane();
  const options: unknown[] = [];
  await observed(() => recordPutBack(["--record-put-back"], (command, given) => {
    if (kindOf(command) !== "drift") options.push(given);
    return control.ssh(command);
  }, clock()));
  assert.match(control.commands[0]!, / -p Description a11y-fleet-deploy /);
  assert.deepEqual(options, Array(4).fill({ capture: true, timeoutMs: 60_000 }));
});

test("A11-1072: the command itself handles --record-put-back: beside another flag it is refused before anything is asked", () => {
  const command = fileURLToPath(new URL("./fleet-playbook.ts", import.meta.url));
  const run = spawnSync(process.execPath, [command, "--playbook=deploy.yml", "--record-put-back", "--apply"],
    { encoding: "utf8", timeout: 60_000, env: { ...process.env, A11Y_CONTROL_HOST: "192.0.2.1", A11Y_PVE_KEY: command } });
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /REFUSING --record-put-back: it stands alone or beside --limit=, and was given --apply/);
});

test("A11-1072: a box that failed is not read back even when its report line is in the log", async () => {
  const control = plane({ log: logOf({ read: ["a11y-worker-7", "a11y-worker-9"], recapped: ["a11y-worker-7"], failed: ["a11y-worker-9"] }) });
  const { result, out } = await flag(control);
  assert.equal(result, 1);
  assert.match(out, /NOT read back: a11y-worker-9: the deploy failed there/);
});

// A11-1094 -- several deploys held at once.

const OLDER = "2026-12-25T01:30:00.000Z";
type Block = { startedAt?: string; trial?: boolean; invocation?: string; active?: string; sub?: string };
const block = (boxes: string[] | undefined, { startedAt = STARTED, trial = false, invocation = INVOCATION, ...rest }: Block = {}) =>
  unit({ invocation, description: deployDescription({ trial, startedAt, boxes }), ...rest });
const journalOf = (boxes: string[]) => logOf({ read: boxes });

/** A control plane that holds several runs, each with its own journal. */
function several(runs: { state: string; invocation: string; log: string }[], records = BOTH.map((box) => record(box))) {
  const control = plane({ records, state: runs.map((run) => run.state).join("\n") });
  const ssh = (command: string) => (command.startsWith("journalctl") ? runs.find((run) => command.includes(run.invocation))!.log : control.ssh(command));
  return { ...control, ssh };
}

const held = (boxes: string[], invocation: string, extra: Block = {}) =>
  ({ state: block(boxes, { ...extra, invocation }), invocation, log: journalOf(boxes) });
const [SEVEN, NINE] = BOTH as [string, string];
const A = "a".repeat(32), B = "b".repeat(32), C = "c".repeat(32);
const limited = (control: { ssh: (command: string) => string }, ...limit: string[]) => flag(control as ReturnType<typeof plane>, ["--record-put-back", ...limit]);

test("A11-1094 --limit finds its own run among two put-backs and a trial, and clears only its boxes", async () => {
  const runs = [held([SEVEN], A, { startedAt: OLDER }), held([NINE], B), held(["a11y-worker-11"], C, { trial: true })];
  const one = several(runs);
  assert.equal((await limited(one, `--limit=${SEVEN}`)).result, 0);
  assert.deepEqual(one.records(), [NINE]);
  const other = several(runs);
  assert.equal((await limited(other, `--limit=${NINE}`)).result, 0);
  assert.deepEqual(other.records(), [SEVEN]);
  const both = several(runs);
  assert.equal((await limited(both, `--limit=${SEVEN},${NINE}`)).result, 0, "boxes with different runs: each is recorded");
  assert.deepEqual(both.records(), []);
});

test("A11-1094 --limit takes the box's LATEST run, a whole-fleet one included, and refuses a trial or a run still going", async () => {
  const cases: [string, { state: string; invocation: string; log: string }[], RegExp][] = [
    ["a later trial", [held([SEVEN], A, { startedAt: OLDER }), held([SEVEN], B, { trial: true })], /for a11y-worker-7, the last run was a trial/],
    ["a later run still going", [held([SEVEN], A, { startedAt: OLDER }), held([SEVEN], B, { sub: "running" })], /still running/],
    ["a later whole-fleet trial", [held([SEVEN], A, { startedAt: OLDER }), { state: block(undefined, { trial: true, invocation: B }), invocation: B, log: "" }], /was a trial/],
    ["a run of an older command still going", [held([SEVEN], A), { state: unit({ invocation: B, description: "x", sub: "running" }), invocation: B, log: "" }], /still running/],
    ["no run that names it", [held([NINE], A)], /no run of the deploy that the control plane holds names a11y-worker-7/],
    ["only a run of an older command", [{ state: unit({ description: "x" }), invocation: A, log: "" }], /started by an older command/],
  ];
  for (const [what, runs, why] of cases) {
    const control = several(runs);
    const { result, out } = await limited(control, `--limit=${SEVEN}`);
    assert.equal(result, 2, what);
    assert.match(out, why, what);
    assert.deepEqual(control.records(), BOTH, what);
  }
});

test("A11-1094 one refused box refuses the whole command before anything is written", async () => {
  const control = several([held([SEVEN], A), held([NINE], B, { trial: true })]);
  assert.equal((await limited(control, `--limit=${SEVEN},${NINE}`)).result, 2);
  assert.deepEqual(control.records(), BOTH);
});

test("A11-1094 --limit names a box its run never reported: not read back, exit 1", async () => {
  const control = several([{ state: block(undefined), invocation: A, log: journalOf([NINE]) }]);
  const { result, out } = await limited(control, `--limit=${SEVEN}`);
  assert.equal(result, 1);
  assert.match(out, /NOT read back: a11y-worker-7/);
  assert.deepEqual(control.records(), BOTH, "and the box the run did read back is outside the limit");
});

test("A11-1094 --limit=a11y_workers is the whole fleet", async () => {
  const control = plane();
  assert.equal((await limited(control, "--limit=a11y_workers")).result, 0);
  assert.deepEqual(control.records(), []);
});

test("A11-1094 without --limit: the one finished put-back beside a trial is recorded", async () => {
  const control = several([held([SEVEN], A, { startedAt: OLDER }), held([NINE], B, { trial: true, sub: "running" })]);
  assert.equal((await limited(control)).result, 0);
  assert.deepEqual(control.records(), [NINE]);
});

test("A11-1094 without --limit: several put-backs, or one beside a put-back still going, refuse with the command for each", async () => {
  const two = several([held([SEVEN], A, { startedAt: OLDER }), held([NINE], B)]);
  const { result, out } = await limited(two);
  assert.equal(result, 2);
  assert.ok(out.includes(`${RECORD_PUT_BACK_COMMAND} --limit=${SEVEN}`) && out.includes(`${RECORD_PUT_BACK_COMMAND} --limit=${NINE}`), out);
  assert.deepEqual(two.records(), BOTH);
  const going = several([held([SEVEN], A), held([NINE], B, { sub: "running" })]);
  const refusedOne = await limited(going);
  assert.equal(refusedOne.result, 2);
  assert.ok(refusedOne.out.includes(`--limit=${SEVEN}`), refusedOne.out);
});

test("A11-1094 a run without boxes in its description is offered with the boxes of its journal", async () => {
  const control = several([{ state: block(undefined, { startedAt: OLDER }), invocation: A, log: journalOf([SEVEN]) }, held([NINE], B)]);
  const { out } = await limited(control);
  assert.ok(out.includes(`--limit=${SEVEN}    (started ${OLDER})`), out);
});

test("A11-1094 the unit record of every deploy is asked for, named and by pattern", async () => {
  const control = plane();
  await limited(control);
  assert.match(control.commands[0]!, /^systemctl show .*-p Description a11y-fleet-deploy 'a11y-fleet-deploy-\*\.service'/);
});

test("A11-1094 records that keep changing are said as NOT written, with the command for the same boxes", async () => {
  const control = plane();
  const ssh = (command: string) => (command.includes("trials.json") && !command.startsWith("if ") ? "changed\n" : control.ssh(command));
  const { result, out } = await limited({ ssh }, `--limit=${SEVEN}`);
  assert.equal(result, 1);
  assert.match(out, /NOT written: .*changed under this command.*--record-put-back --limit=a11y-worker-7/);
});

test("A11-1094: a write refused because the box was booked again does not say that box was cleared", async () => {
  const control = plane();
  let booked = false;
  const ssh = (command: string) => {
    if (kindOf(command) !== "write" || booked) return control.ssh(command);
    booked = true;
    // Another command books a new trial on the box between this command's read and its write.
    control.ssh(`echo ${Buffer.from(JSON.stringify([record(SEVEN, "2026-12-26T00:00:00.000Z"), record(NINE)])).toString("base64")} | base64 -d trials.json`);
    return "changed\n";
  };
  const { out } = await flag({ ...control, ssh } as ReturnType<typeof plane>);
  assert.deepEqual(control.records(), [SEVEN]);
  assert.match(out, /trial record kept: a11y-worker-7/);
  assert.match(out, /trial put back: a11y-worker-9 read back/);
});

test("A11-1094 two boxes of one run are recorded together, once", async () => {
  const control = several([held([SEVEN, NINE], A)]);
  const { result, out } = await limited(control, `--limit=${SEVEN},${NINE}`);
  assert.equal(result, 0);
  assert.deepEqual(control.records(), []);
  assert.ok(out.includes(`on ${SEVEN}, ${NINE}`), out);
});

test("A11-1094 two --limit flags are refused", async () => {
  const control = plane();
  assert.equal((await limited(control, `--limit=${SEVEN}`, `--limit=${NINE}`)).result, 2);
  assert.deepEqual(control.asks, []);
});

test("A11-1094 records not confirmed with --limit give the command for the same boxes", async () => {
  const control = plane({ drop: (kind) => kind === "read" });
  let now = 0;
  const { result, out } = await observed(() => recordPutBack(["--record-put-back", `--limit=${SEVEN}`], control.ssh, { now: () => now, wait: async (ms) => { now += ms; } }));
  assert.equal(result, 1);
  assert.match(out, /NOT confirmed.*--record-put-back --limit=a11y-worker-7/);
});

test("A11-1094 the drift record is re-taken for the boxes of --limit only", async () => {
  const control = plane();
  const { out } = await limited(control, `--limit=${SEVEN}`);
  assert.match(out, /re-taking the drift record for a11y-worker-7 \(/);
});

test("A11-1094 the command offered takes the description's boxes over the journal's", async () => {
  const control = several([{ ...held([SEVEN], A, { startedAt: OLDER }), log: journalOf(BOTH) }, held([NINE], B)]);
  const { out } = await limited(control);
  assert.ok(out.includes(`--limit=${SEVEN}    (started ${OLDER})`), out);
});

test("A11-1094 one unit whose state cannot be read refuses, and one still activating with no invocation yet counts as running", async () => {
  const unread = several([held([SEVEN], A), { state: "Description=x\n", invocation: B, log: "" }]);
  assert.match((await limited(unread)).out, /state could not be read/);
  const starting = several([held([SEVEN], A, { startedAt: OLDER }), { state: block([SEVEN], { invocation: "", active: "activating", sub: "start" }), invocation: B, log: "" }]);
  const { result, out } = await limited(starting, `--limit=${SEVEN}`);
  assert.equal(result, 2);
  assert.match(out, /still running/);
});
