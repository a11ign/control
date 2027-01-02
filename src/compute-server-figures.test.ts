/**
 * THE COMPUTE SERVER'S FIGURES (A11-1261): `agents` asks the gate for `figures`. The playbook's own tasks install the gate into a folder of the test's and read it
 * back; the gate then reads a stand-in `/proc` and `/sys`, and a stand-in `systemctl` says which passes are at work.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { skip } from "./checkout-follow/fleet-jobs-install-play.fixture.ts";

const ANSIBLE = resolve(import.meta.dirname, "../ansible");
const GATE = join(ANSIBLE, "compute/files/foresay-gate.py");

type Answer = { status: number | null; said: string; refused: string };
type Server = { home: string; proc: string; sys: string; ask: (asked: string, env?: Record<string, string>) => Answer; figures: (env?: Record<string, string>) => Record<string, unknown> };

function inAFolder(look: (home: string) => void) {
  const home = mkdtempSync(join(tmpdir(), "compute-figures-"));
  try { look(home); } finally { rmSync(home, { recursive: true, force: true }); }
}

function put(root: string, path: string, text: string) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

const PRESSURE = (some: number, full: number) => `some avg10=1.00 avg60=1.00 avg300=1.00 total=${some}\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=${full}\n`;
const TICKS = Number(spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).stdout) || 100;

function onAServer(look: (server: Server) => void) {
  inAFolder((folder) => {
    const [home, proc, sys, bin] = ["home", "proc", "sys", "bin"].map((name) => join(folder, name)) as [string, string, string, string];
    for (const each of [home, bin]) mkdirSync(each);
    put(proc, "stat", `cpu  9 9 9 9 9\ncpu0 ${[1, 2, 3, 4, 5].map((n) => n * TICKS).join(" ")} 6 7\ncpu1 ${[6, 7, 8, 9, 10].map((n) => n * TICKS).join(" ")} 6 7\nintr 12\n`);
    put(proc, "loadavg", "1.50 2.50 3.50 2/900 12345\n");
    put(proc, "meminfo", "MemTotal:       1000 kB\nMemFree:         100 kB\nMemAvailable:    400 kB\nHugePages_Total:   0\n");
    for (const [resource, some] of [["cpu", 3_000_000], ["memory", 2_000_000], ["io", 1_000_000]] as const) put(proc, `pressure/${resource}`, PRESSURE(some, 500_000));
    put(sys, "class/hwmon/hwmon0/name", "nvme\n");
    put(sys, "class/hwmon/hwmon1/name", "k10temp\n");
    put(sys, "class/hwmon/hwmon1/temp1_input", "55250\n");
    // `at-work` holds the units that are active; `silent` is a systemd that does not answer.
    writeFileSync(join(bin, "systemctl"), '#!/bin/sh\necho "$@ $XDG_RUNTIME_DIR" >> "$HOME/../looks"\n[ ! -f "$HOME/../silent" ] || exit 1\nshift 2\nfor unit; do grep -qx "$unit" "$HOME/../at-work" && echo active || echo inactive; done\n', { mode: 0o755 });
    writeFileSync(join(folder, "at-work"), "");
    const ask = (asked: string, env: Record<string, string> = {}) => {
      const { status, stdout, stderr } = spawnSync("python3", [GATE], { encoding: "utf8", env: { HOME: home, PATH: `${bin}:${process.env["PATH"]}`, SSH_ORIGINAL_COMMAND: asked, FORESAY_GATE_PROC: proc, FORESAY_GATE_SYS: sys, ...env } });
      return { status, said: stdout, refused: stderr };
    };
    const figures = (env?: Record<string, string>) => {
      const { status, said, refused } = ask("figures", env);
      assert.deepEqual([status, refused], [0, ""]);
      return JSON.parse(said) as Record<string, unknown>;
    };
    look({ home, proc, sys, ask, figures });
  });
}

/** A pass as `submit` leaves it. */
function aPass({ home }: Server, name: string, { atWork = true, turn = "", ended = false } = {}) {
  mkdirSync(join(home, "runs", name), { recursive: true });
  if (turn) mkdirSync(join(home, ".local/share/a11ign/dev-loop/out", `${name}${turn === "under way" ? ".unfinished" : ""}`), { recursive: true });
  if (ended) writeFileSync(join(home, "runs", name, "ended"), "0\n");
  if (atWork) writeFileSync(join(home, "../at-work"), `foresay-pass-${name}\n`, { flag: "a" });
}

const everything = (folder: string) => readdirSync(folder, { recursive: true }).map(String).sort();

test("the gate tells the server's processors, load, pressure, memory, disk and heat as numbers, and changes nothing", () => onAServer((server) => {
  aPass(server, "secret-name", { turn: "under way" });
  const before = everything(server.home);
  const { said } = server.ask("figures");
  const { disk_bytes: disks, ...told } = JSON.parse(said);
  assert.deepEqual(told, {
    logical_cpus: 2, cpu_seconds: { 0: { user: 1, nice: 2, system: 3, idle: 4, io_wait: 5 }, 1: { user: 6, nice: 7, system: 8, idle: 9, io_wait: 10 } },
    load: { 1: 1.5, 5: 2.5, 15: 3.5 }, memory_bytes: { total: 1_024_000, available: 409_600 }, temperature_celsius: { k10temp: 55.25 },
    pressure_seconds: { cpu: { some: 3, full: 0.5 }, memory: { some: 2, full: 0.5 }, io: { some: 1, full: 0.5 } }, passes: { running: 1, waiting: 0 },
  });
  assert.deepEqual(Object.keys(disks.root).sort(), ["available", "total", "used"]);
  assert.ok(disks.root.total > 0 && disks.root.used + disks.root.available <= disks.root.total);
  assert.doesNotMatch(said, /secret-name|\//);
  assert.deepEqual(everything(server.home), before);
}));

test("the home's disk is told where it is another one than the root's, and not where it is the same", { skip: process.platform !== "linux" && "needs a second disk" }, () => onAServer((server) => {
  const disksWith = (root: string) => Object.keys(server.figures({ FORESAY_GATE_ROOT: root }).disk_bytes as object);
  assert.deepEqual(disksWith(server.home), ["root"]);
  // The tests' temporary folder is on one disk or another, by how it is run: one of these is not it.
  const other = ["/", "/dev/shm", "/run"].find((root) => statSync(root).dev !== statSync(server.home).dev)!;
  assert.deepEqual(disksWith(other), ["root", "home"]);
}));

test("a part that cannot be read is left out, never 0, and the others still go", () => onAServer((server) => {
  const whole = Object.keys(server.figures()).sort();
  const without = (key: string) => whole.filter((each) => each !== key);
  const missing = (root: string, path: string, keys: string[], env?: Record<string, string>) => {
    const text = readFileSync(join(root, path), "utf8");
    rmSync(join(root, path));
    assert.deepEqual(Object.keys(server.figures(env)).sort(), keys, path);
    writeFileSync(join(root, path), text);
  };
  missing(server.proc, "stat", without("cpu_seconds").filter((key) => key !== "logical_cpus"));
  missing(server.proc, "loadavg", without("load"));
  missing(server.proc, "meminfo", without("memory_bytes"));
  missing(server.sys, "class/hwmon/hwmon1/temp1_input", without("temperature_celsius"));
  rmSync(join(server.proc, "pressure/io"));
  assert.deepEqual(Object.keys(server.figures().pressure_seconds as object), ["cpu", "memory"]);
  rmSync(join(server.proc, "pressure"), { recursive: true });
  assert.deepEqual(Object.keys(server.figures()).sort(), without("pressure_seconds"));
  assert.ok(!("disk_bytes" in server.figures({ FORESAY_GATE_ROOT: "/nowhere" })));
  writeFileSync(join(server.proc, "stat"), "intr 12\n");
  assert.ok(!("logical_cpus" in server.figures()));
}));

test("a pass with its turn runs, one without waits, and one that ended or whose unit is gone is neither", () => onAServer((server) => {
  assert.deepEqual(server.figures().passes, { running: 0, waiting: 0 }, "no folder of runs yet");
  aPass(server, "reading", { turn: "under way" });
  aPass(server, "fetched", { turn: "done" });
  aPass(server, "queued");
  aPass(server, "over", { turn: "done", ended: true });
  aPass(server, "died", { atWork: false, turn: "under way" });
  assert.deepEqual(server.figures().passes, { running: 2, waiting: 1 });
  const looks = readFileSync(join(server.home, "../looks"), "utf8").trim().split("\n");
  assert.equal(looks.length, 1, "systemd is asked once for all of them");
  assert.match(looks[0]!, new RegExp(`^--user is-active .* /run/user/${process.getuid!()}$`));
  assert.ok(!looks[0]!.includes("foresay-pass-over"));
  writeFileSync(join(server.home, "../silent"), "");
  const answer = server.figures();
  assert.ok(!("passes" in answer) && "logical_cpus" in answer);
}));

test("figures takes no word, and the gate knows no other new command", () => onAServer(({ ask, home }) => {
  assert.match(ask("").refused, /^foresay-gate: say one of submit, status, log, fetch, recording, figures, keep, release\n$/);
  const refusals: Record<string, RegExp> = { "figures /etc/passwd": /figures is not asked so/, "figures --all": /figures is not asked so/, "read one out": /say one of/, "disk": /say one of/, "figures;id": /say one of/ };
  for (const [asked, why] of Object.entries(refusals)) {
    const { status, said, refused } = ask(asked);
    assert.deepEqual([asked, status, said], [asked, 1, ""]);
    assert.match(refused, why, asked);
  }
  assert.deepEqual(readdirSync(home), []);
}));

test("the playbook installs the gate with its figures, reads them back, and a second run changes nothing", { skip }, () => inAFolder((home) => {
  const [play] = parse(readFileSync(join(ANSIBLE, "compute-server.yml"), "utf8"));
  const installed = join(home, "foresay-gate");
  const task = (name: string) => play.tasks.find((each: { name: string }) => each.name === name);
  const copy = task("What another computer may ask of Foresay here");
  const module = task("What is removed of old passes");      // the gate imports it, from the folder it lies in
  const turns = task("What orders the copies of the passes");      // and this module of it too
  const ask = task("Ask the gate for the server's figures");
  assert.equal(ask["ansible.builtin.command"], copy["ansible.builtin.copy"].dest, "the installed gate is the one asked");
  assert.deepEqual([ask.become_user, ask.environment.SSH_ORIGINAL_COMMAND], ["foresay", "figures"]);
  const tasks = [
    { ...module, "ansible.builtin.copy": { ...module["ansible.builtin.copy"], src: join(ANSIBLE, "compute/files/foresay_tidy.py"), dest: join(home, "foresay_tidy.py") } },
    { ...turns, "ansible.builtin.copy": { ...turns["ansible.builtin.copy"], src: join(ANSIBLE, "compute/files/foresay_turns.py"), dest: join(home, "foresay_turns.py") } },
    { ...copy, "ansible.builtin.copy": { ...copy["ansible.builtin.copy"], src: GATE, dest: installed } },
    { ...ask, become_user: undefined, environment: { ...ask.environment, HOME: home }, "ansible.builtin.command": installed },
    task("The figures hold the processors, the memory and the disk"),
  ];
  writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, tasks }], { version: "1.1" }));
  const played = () => {
    const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: home, encoding: "utf8", env: { ...process.env, ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    return ran.stdout;
  };
  assert.match(played(), /changed=3 /);
  assert.match(played(), /changed=0 /);
  // The read-back fails the play where any of the three is not in the answer.
  const whole = { logical_cpus: 1, memory_bytes: {}, disk_bytes: {} };
  for (const lacking of Object.keys(whole)) {
    const answer = JSON.stringify({ ...whole, [lacking]: undefined });
    writeFileSync(join(home, "play.yml"), stringify([{ hosts: "localhost", gather_facts: false, vars: { gate_figures: { stdout: answer } }, tasks: [tasks.at(-1)] }], { version: "1.1" }));
    const ran = spawnSync("ansible-playbook", ["-i", "localhost,", "-c", "local", "play.yml"], { cwd: home, encoding: "utf8", env: { ...process.env, ANSIBLE_LOCALHOST_WARNING: "false", OBJC_DISABLE_INITIALIZE_FORK_SAFETY: "YES" } });
    assert.match(ran.stdout, /Assertion failed/, lacking);
  }
}));
