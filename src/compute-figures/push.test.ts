/**
 * THE SENDER (A11-1261): what the server answers reaches the store under the names the other hosts use, a fetch that fails sends nothing and names no address,
 * and the run ends 1 while the server's disk is over 80% full. The server is a local script, the store a local HTTP server.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { print, push } from "./push.ts";
import type { PushDeps } from "./push.ts";
import { samplesOf } from "./samples.ts";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const ADDRESS = "192.0.2.77";
/** A disk of which `used` in a hundred of what a user can have is taken; the blocks kept for root are in neither. */
const disk = (used: number) => ({ total: 1000, used, available: 100 - used });
const answer = (used = 50) => ({
  logical_cpus: 2, cpu_seconds: { 0: { user: 1, nice: 2, system: 3, idle: 4, io_wait: 5 } }, load: { 1: 1.5, 5: 2.5, 15: 3.5 },
  pressure_seconds: { cpu: { some: 3, full: 0 }, io: { some: 1 } }, memory_bytes: { total: 1000, available: 400 }, disk_bytes: { root: disk(used) },
  temperature_celsius: { k10temp: 55.5 }, passes: { running: 2, waiting: 0 },
});

const prints = (value: unknown) => `cat <<'END'\n${typeof value === "string" ? value : JSON.stringify(value)}\nEND`;

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "compute-push-"));
  const posted: Buffer[] = [];
  const store = { status: 204, silent: false };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => { posted.push(Buffer.concat(chunks)); if (!store.silent) res.writeHead(store.status).end(); });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  // A test that fails before it closes the store must end, not hang.
  server.unref();
  server.on("connection", (socket) => socket.unref());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const script = join(dir, "foresay-server");
  const said: string[] = [];
  const answers = (does: string) => writeFileSync(script, `${does}\n`);
  const deps: PushDeps = { metrics: () => url, command: { file: "sh", args: [script, "figures"] }, recordPath: join(dir, "state/record.json"), now: () => NOW, log: (line) => said.push(line), fetchTimeoutMs: 5000, sendTimeoutMs: 2000 };
  const record = () => JSON.parse(readFileSync(deps.recordPath, "utf8"));
  const close = () => { server.closeAllConnections(); server.close(); };
  return { deps, said, posted, store, answers, record, close };
}

test("each figure has the name and labels the other hosts' have, and the host is a fixed word", () => {
  const told = samplesOf({ ...answer(75), disk_bytes: { root: disk(75), home: disk(10) } }).map(({ name, labels, value }) => {
    const { host, ...rest } = labels;
    assert.equal(host, "compute-server");
    return `${name}{${Object.entries(rest).map(([k, v]) => `${k}=${v}`).join(",")}} ${value}`;
  });
  const cpu = ["user", "nice", "system", "idle", "io_wait"].map((mode, i) => `host_cpu_seconds_total{cpu=0,mode=${mode}} ${i + 1}`);
  const diskOf = (mountpoint: string, used: number) => ["total_bytes{M} 1000", `used_bytes{M} ${used}`, `free_bytes{M} ${100 - used}`, `used_ratio{M} ${used / 100}`].map((each) => `host_filesystem_${each.replace("M", `mountpoint=${mountpoint}`)}`);
  assert.deepEqual(told, [
    "host_logical_cpus{} 2", ...cpu, "host_load1{} 1.5", "host_load5{} 2.5", "host_load15{} 3.5",
    "host_pressure_seconds_total{resource=cpu,kind=some} 3", "host_pressure_seconds_total{resource=cpu,kind=full} 0", "host_pressure_seconds_total{resource=io,kind=some} 1",
    "host_memory_total_bytes{} 1000", "host_memory_available_bytes{} 400", ...diskOf("/", 75), ...diskOf("/home", 10),
    "host_temperature_celsius{component=k10temp Tctl} 55.5", "a11y_compute_passes{state=running} 2", "a11y_compute_passes{state=waiting} 0",
  ]);
});

test("an Intel processor's heat has the collector's name for it too", () => {
  assert.deepEqual(samplesOf({ temperature_celsius: { coretemp: 40 } }).map((s) => s.labels.component), ["coretemp Package id 0"]);
});

test("nothing but finite numbers of known fields is sent on, and no text of the answer becomes a label", () => {
  const hostile = { logical_cpus: "many", load15: 1, memory_bytes: { total: Infinity }, address: ADDRESS, cpu_seconds: { [ADDRESS]: { user: 1 }, 0: { steal: 4, user: "x" } }, load: { 1: null, 60: 2 }, disk_bytes: { [`/srv/${ADDRESS}`]: disk(1), root: { used: 0, available: 0 } }, temperature_celsius: { [ADDRESS]: 1 }, passes: ADDRESS };
  assert.deepEqual(samplesOf(hostile).map((s) => [s.name, s.value]), [["host_filesystem_used_bytes", 0], ["host_filesystem_free_bytes", 0]]);
  for (const not of [null, 3, "text", []]) assert.deepEqual(samplesOf(not), []);
});

test("an answer is posted and recorded, and the run ends 0 at 80% and 1 above it, after the send", async () => {
  const run = await setup();
  run.answers(prints(answer(80)));
  assert.equal(await push(run.deps), 0, run.said.join());
  assert.equal(run.posted.length, 1);
  assert.deepEqual(run.record(), { attemptedAt: "2027-01-01T12:00:00.000Z", failures: [], sent: "2027-01-01T12:00:00.000Z", full: { "/": false } });
  run.answers(prints(answer(81)));
  assert.equal(await push(run.deps), 1);
  assert.equal(run.posted.length, 2);
  assert.deepEqual(run.record().full, { "/": true });
  assert.deepEqual(run.said, ["compute-figures: error=compute-disk-full mount=/ used=81.0%"]);
  run.close();
});

test("one full disk is enough, and an answer that leaves it out does not clear it", async () => {
  const run = await setup();
  run.answers(prints({ disk_bytes: { root: disk(10), home: disk(90) } }));
  assert.equal(await push(run.deps), 1);
  run.answers(prints({ disk_bytes: { root: disk(10) } }));
  assert.equal(await push(run.deps), 1);
  assert.equal(run.said.at(-1), "compute-figures: error=compute-disk-full mount=/home at the last answer");
  run.answers(prints({ disk_bytes: { root: disk(10), home: disk(20) } }));
  assert.equal(await push(run.deps), 0);
  run.close();
});

test("a fetch that fails sends nothing, names no address, and repeats the last disk verdict", async () => {
  const failing = `echo "ssh: connect to host ${ADDRESS} port 22: No route to host" >&2; echo ${ADDRESS}; exit 255`;
  const failures = { [failing]: "no answer from the compute server", [`echo ${ADDRESS} is not JSON`]: "the answer was not JSON", [`sleep 30; echo ${ADDRESS}`]: "no answer from the compute server",
    [`trap '' TERM; sleep 30; echo ${ADDRESS}`]: "no answer from the compute server" };
  for (const [does, why] of Object.entries(failures)) {
    const run = await setup();
    const deps = { ...run.deps, fetchTimeoutMs: 400 };
    const fails = async (exit: number) => {
      run.answers(does);
      const posts = run.posted.length;
      const started = Date.now();
      assert.equal(await push(deps), exit, why);
      assert.ok(Date.now() - started < 5000, `${why} took ${Date.now() - started} ms`);
      assert.equal(run.posted.length, posts, "no sample, and so no 0");
      assert.deepEqual(run.record().failures, [why]);
      assert.ok(!`${run.said.join()}${readFileSync(run.deps.recordPath, "utf8")}`.includes(ADDRESS));
    };
    await fails(0);
    run.answers(prints(answer(81)));
    await push(deps);
    await fails(1);
    await fails(1);
    assert.equal(run.said.at(-1), "compute-figures: error=compute-disk-full mount=/ at the last answer");
    assert.equal(run.record().sent, "2027-01-01T12:00:00.000Z", "the last accepted send is kept");
    run.answers(prints(answer(80)));
    await push(deps);
    await fails(0);
    run.close();
  }
});

test("an answer with no disk figure keeps the last verdict too", async () => {
  const run = await setup();
  run.answers(prints(answer(81)));
  await push(run.deps);
  run.answers(prints({ logical_cpus: 2 }));
  assert.equal(await push(run.deps), 1);
  assert.equal(run.posted.length, 2);
  run.close();
});

test("a send that the store refuses, or never gets, ends 1 in fixed words and is not recorded as sent", async () => {
  const run = await setup();
  run.answers(prints(answer()));
  run.store.status = 500;
  assert.equal(await push(run.deps), 1);
  assert.deepEqual([run.record().failures, run.record().sent], [["sending the figures: HTTP 500"], null]);
  run.close();
  assert.equal(await push(run.deps), 1);
  assert.deepEqual(run.record().failures, ["sending the figures: no answer"]);
});

test("a store that never answers is given up at the limit", async () => {
  const run = await setup();
  run.answers(prints(answer()));
  run.store.silent = true;
  const started = Date.now();
  assert.equal(await push({ ...run.deps, sendTimeoutMs: 300 }), 1);
  assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
  run.close();
});

test("a disk figure that is not a number makes no ratio", () => {
  for (const root of [{ used: true, available: 1 }, { used: 1, available: true }]) {
    assert.ok(!samplesOf({ disk_bytes: { root } }).some((s) => s.name === "host_filesystem_used_ratio"), JSON.stringify(root));
  }
});

test("run as the unit runs it, it takes the store from the host file and the server's command from the home", async () => {
  const run = await setup();
  const home = mkdtempSync(join(tmpdir(), "compute-home-"));
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  mkdirSync(join(home, ".atomaut"));
  writeFileSync(join(home, ".local/bin/foresay-server"), `#!/bin/sh\n[ "$1" = figures ] && ${prints(answer())}\n`, { mode: 0o755 });
  const host = (text: string) => writeFileSync(join(home, ".atomaut/host.json"), text);
  const program = fileURLToPath(new URL("push.ts", import.meta.url));
  const ran = (env: Record<string, string> = {}) => new Promise<{ code: number | null; said: string }>((resolve) => {
    const child = spawn(process.execPath, [program], { env: { PATH: process.env.PATH, HOME: home, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { said += chunk; });
    child.on("close", (code) => resolve({ code, said }));
  });
  host(JSON.stringify({ tickets: { monitoring: { metrics: run.deps.metrics() } } }));
  assert.deepEqual(await ran(), { code: 0, said: "" });
  assert.equal(run.posted.length, 1);
  assert.ok(existsSync(join(home, ".local/state/a11ign/compute-figures.json")));
  const other = join(home, "other.json");
  writeFileSync(other, JSON.stringify({ tickets: { monitoring: { metrics: "" } } }));
  assert.match((await ran({ ATOMAUT_HOST: other })).said, /nothing is sent/);
  host(`{ "secret": ${ADDRESS}`);
  const broken = await ran();
  assert.deepEqual(broken, { code: 1, said: "compute-figures: the run failed (SyntaxError)\n" });
  run.close();
});

test("with no monitoring address nothing is asked or sent", async () => {
  const run = await setup();
  assert.equal(await push({ ...run.deps, metrics: () => null, command: { file: "/nowhere", args: [] } }), 0);
  assert.match(run.said.join(), /nothing is sent/);
  assert.equal(existsSync(run.deps.recordPath), false);
  run.close();
});

test("--print shows what would be sent, and sends and writes nothing", async () => {
  const run = await setup();
  run.answers(prints(answer()));
  assert.equal(await print(run.deps), 0);
  assert.ok(run.said.includes('a11y_compute_passes{state="running",host="compute-server"} 2'), run.said.join("\n"));
  assert.deepEqual([run.posted.length, existsSync(run.deps.recordPath)], [0, false]);
  assert.equal(await print({ ...run.deps, command: { file: "/nowhere", args: [] } }), 1);
  assert.equal(run.said.at(-1), "compute-figures: no answer from the compute server");
  run.close();
});
