/**
 * THE SENDER (A11-1061): a monitoring address that does not answer delays nothing and loses no line, and what is sent is remote write.
 * The control plane is a local process that answers as `remote.ts` does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOOKBACK_MS } from "./errors.ts";
import type { ErrorLine } from "./errors.ts";
import { emptyOutbox, loadOutbox, MAX_BYTES, MAX_LINES, takeIn, timeIdle } from "./outbox.ts";
import { logLine, metricsAddress, print, push } from "./push.ts";
import type { PushDeps } from "./push.ts";
import { remoteWriteBody, snappyBlock } from "./remote-write.ts";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const line = (id: string, over: Partial<ErrorLine> = {}): ErrorLine => ({ id, at: NOW - 60_000, box: "a11y-worker-2", kind: "memory-low", job: "none", reader: "none", ...over });

// ---- the wire form, decoded by a reader written for the test -----------------------------------------------------------------------------------------

function readVarint(data: Buffer, from: number): [number, number] {
  let value = 0n;
  let shift = 0n;
  let at = from;
  for (;;) {
    const byte = data[at++]!;
    value |= BigInt(byte & 0x7f) << shift;
    if (byte < 0x80) return [Number(value), at];
    shift += 7n;
  }
}

function unsnappy(block: Buffer): Buffer {
  const [length, start] = readVarint(block, 0);
  let at = start;
  const parts: Buffer[] = [];
  while (at < block.length) {
    assert.equal(block[at], 61 << 2, "a literal with a two-byte length");
    const size = block.readUInt16LE(at + 1) + 1;
    parts.push(block.subarray(at + 3, at + 3 + size));
    at += 3 + size;
  }
  const data = Buffer.concat(parts);
  assert.equal(data.length, length);
  return data;
}

/** The fields of one protobuf message: [number, value]. */
function fields(data: Buffer): [number, Buffer | number][] {
  const found: [number, Buffer | number][] = [];
  let at = 0;
  while (at < data.length) {
    const [tag, afterTag] = readVarint(data, at);
    at = afterTag;
    if ((tag & 7) === 1) { found.push([tag >> 3, data.readDoubleLE(at)]); at += 8; continue; }
    const [value, afterValue] = readVarint(data, at);
    at = afterValue;
    if ((tag & 7) === 2) { found.push([tag >> 3, data.subarray(at, at + value)]); at += value; } else found.push([tag >> 3, value]);
  }
  return found;
}

function decode(body: Buffer) {
  return fields(unsnappy(body)).map(([, series]) => {
    const parts = fields(series as Buffer);
    const labels = parts.filter(([n]) => n === 1).map(([, label]) => fields(label as Buffer).map(([, text]) => String(text)));
    const point = Object.fromEntries(fields(parts.find(([n]) => n === 2)![1] as Buffer));
    return { labels: Object.fromEntries(labels), order: labels.map(([name]) => name), value: point[1], at: point[2] };
  });
}

test("a request of figures is read back as sent, the labels in order, also past 64 KiB", () => {
  const samples = Array.from({ length: 1500 }, (_, i) => ({ name: "a11y_fleet_box_state", labels: { state: "idle", box: `box-${i}` }, value: i / 2 }));
  const body = remoteWriteBody(samples, NOW);
  assert.ok(body.length > 65_536);
  const read = decode(body);
  assert.equal(read.length, 1500);
  assert.deepEqual(read[1499], { labels: { __name__: "a11y_fleet_box_state", box: "box-1499", state: "idle" }, order: ["__name__", "box", "state"], value: 749.5, at: NOW });
  assert.deepEqual(unsnappy(snappyBlock(Buffer.alloc(0))), Buffer.alloc(0));
});

// ---- the run ------------------------------------------------------------------------------------------------------------------------------------------

type Door = { url: string; seen: { path: string; headers: Record<string, unknown>; body: Buffer }[]; close: () => Promise<void>; status: number; silent: boolean };

async function door(): Promise<Door> {
  const seen: Door["seen"] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      seen.push({ path: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
      if (self.silent) return;
      res.writeHead(self.status).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const self: Door = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, status: 204, silent: false,
    close: () => { server.closeAllConnections(); return new Promise((done) => server.close(() => done())); },
  };
  return self;
}

type Plane = { errors?: ErrorLine[]; unread?: string[]; idle?: number; hang?: boolean };

function setup(metrics: string | null, logDoor: string, plane: Plane = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fleet-push-"));
  const asked: string[][] = [];
  const said: string[] = [];
  const clock = { now: NOW };
  const deps: PushDeps = {
    metrics: () => metrics, logDoor, outboxPath: join(dir, "outbox.json"), recordPath: join(dir, "record.json"), cliStatePath: join(dir, "none.json"), now: () => clock.now,
    log: (text) => said.push(text), sendTimeoutMs: 300, readTimeoutMs: 5000,
    transport: (args) => {
      asked.push(args);
      const answer = args[0] === "figures"
        ? { at: new Date(clock.now).toISOString(), samples: [{ name: "a11y_fleet_idle_boxes_while_jobs_wait", labels: {}, value: plane.idle ?? 0 }] }
        : { at: new Date(clock.now).toISOString(), errors: plane.errors ?? [], unread: plane.unread ?? [] };
      return { file: process.execPath, args: ["-e", plane.hang ? "setInterval(() => {}, 1000)" : `process.stdout.write(${JSON.stringify(JSON.stringify(answer))})`] };
    },
  };
  const outbox = () => loadOutbox(deps.outboxPath, () => {});
  return { dir, deps, asked, said, clock, outbox };
}

const sentValues = (d: Door) => Object.fromEntries(decode(d.seen.at(-1)!.body).map((s) => [s.labels.__name__, s.value]));

test("figures go to the metrics door as remote write and error lines to the log door, and both are recorded", async () => {
  const metrics = await door();
  const logs = await door();
  const run = setup(metrics.url, logs.url, { errors: [line("a", { job: "fj-20261227T120001Z-000001", reader: "own" })] });
  assert.equal(await push(run.deps), 0, run.said.join());
  assert.equal(metrics.seen[0]!.path, "/api/v1/write");
  assert.equal(metrics.seen[0]!.headers["content-encoding"], "snappy");
  assert.equal(metrics.seen[0]!.headers["content-type"], "application/x-protobuf");
  assert.deepEqual(sentValues(metrics), { a11y_fleet_idle_boxes_while_jobs_wait: 0, a11y_fleet_error_lines_lost_total: 0, a11y_fleet_error_lines_waiting: 0, a11y_fleet_idle_while_jobs_wait_seconds: 0 });
  assert.match(logs.seen[0]!.path, /^\/insert\/jsonline\?_stream_fields=host,unit&_msg_field=message&_time_field=timestamp$/);
  assert.deepEqual(JSON.parse(logs.seen[0]!.body.toString()), { timestamp: "2026-12-27T11:59:00.000Z",
    message: "error=memory-low box=a11y-worker-2 job=fj-20261227T120001Z-000001 reader=own", host: "a11y-worker-2", unit: "a11y-box", level: "error" });
  assert.deepEqual(JSON.parse(readFileSync(run.deps.recordPath, "utf8")).sent, { at: "2026-12-27T12:00:00.000Z", status: 204, samples: 4 });
  await Promise.all([metrics.close(), logs.close()]);
});

test("A11-1151: a browser-crashed line ends with its exit code and moment, each said when missing, and no other line does", () => {
  const crash = (over: Partial<ErrorLine>) => (JSON.parse(logLine(line("a", { kind: "browser-crashed", ...over }))) as { message: string }).message;
  const head = "error=browser-crashed box=a11y-worker-2 job=none reader=none";
  const old = "module=unknown module_version=unknown offset=unknown exception=unknown";
  assert.equal(crash({ exitCode: "0xc0000005", during: "capture" }), `${head} exit=0xc0000005 during=capture ${old}`);
  assert.equal(crash({ exitCode: null, during: "waiting" }), `${head} exit=none during=waiting ${old}`);
  assert.equal(crash({}), `${head} exit=unknown during=unknown ${old}`, "a worker from before the fields");
  const dumped = (over: Partial<ErrorLine>) => crash({ exitCode: "0xc0000005", during: "capture", ...over }).replace(`${head} exit=0xc0000005 during=capture `, "");
  const nothing = { exceptionCode: null, module: null, moduleVersion: null, offset: null };
  assert.equal(dumped({ dump: "read", exceptionCode: "0xc0000005", module: "msedge.dll", moduleVersion: "155.0.1.2", offset: "0x1a2b" }),
    "module=msedge.dll module_version=155.0.1.2 offset=0x1a2b exception=0xc0000005");
  assert.equal(dumped({ dump: "read", ...nothing, exceptionCode: "0x80000003" }), "module=none module_version=none offset=none exception=0x80000003", "an address in no module");
  assert.equal(dumped({ dump: "none", ...nothing }), "module=no-dump module_version=none offset=none exception=none");
  assert.equal(dumped({ dump: "unreadable", ...nothing }), "module=unreadable module_version=none offset=none exception=none");
  const disk = JSON.parse(logLine(line("a", { kind: "disk-low", exitCode: "0xc0000005", during: "capture" }))) as { message: string };
  assert.equal(disk.message, "error=disk-low box=a11y-worker-2 job=none reader=none");
  const frozen = JSON.parse(logLine(line("a", { kind: "edge-frozen" }))) as { message: string };
  assert.equal(frozen.message, "error=edge-frozen box=a11y-worker-2 job=none reader=none", "A11-1161: a frozen browser did not exit");
});

test("a closed port, a door that never answers and one that answers 500 each end within the limit, and the lines go once when the door answers", async () => {
  const closed = await door();
  await closed.close();
  for (const [name, url, arrange] of [["closed", closed.url, () => {}], ["silent", null, (d: Door) => { d.silent = true; }], ["500", null, (d: Door) => { d.status = 500; }]] as const) {
    const live = await door();
    arrange(live);
    const run = setup(url ?? live.url, url ?? live.url, { errors: [line("a")] });
    const started = Date.now();
    assert.equal(await push(run.deps), 1, name);
    assert.ok(Date.now() - started < 3000, `${name} took ${Date.now() - started} ms`);
    assert.deepEqual(run.outbox().lines.map((l) => l.id), ["a"], name);
    assert.match(run.said.join(), /sending the error lines: .*sending the figures: /, name);
    assert.equal(JSON.parse(readFileSync(run.deps.recordPath, "utf8")).sent, null);
    await live.close();

    const metrics = await door();
    const logs = await door();
    assert.equal(await push({ ...run.deps, metrics: () => metrics.url, logDoor: logs.url }), 0, name);
    assert.equal(await push({ ...run.deps, metrics: () => metrics.url, logDoor: logs.url }), 0, name);
    assert.equal(logs.seen.length, 1, `${name}: the line is sent once, though it was read again`);
    assert.deepEqual(run.outbox().lines, []);
    await Promise.all([metrics.close(), logs.close()]);
  }
});

test("a failed send keeps the time of the last accepted one", async () => {
  const metrics = await door();
  const run = setup(metrics.url, metrics.url);
  await push(run.deps);
  metrics.status = 500;
  run.clock.now += 60_000;
  await push(run.deps);
  assert.equal(JSON.parse(readFileSync(run.deps.recordPath, "utf8")).sent.at, "2026-12-27T12:00:00.000Z");
  await metrics.close();
});

test("a control plane that does not answer ends at the limit, and the sender's own figures still go", async () => {
  const metrics = await door();
  const run = setup(metrics.url, metrics.url, { hang: true });
  assert.equal(await push({ ...run.deps, readTimeoutMs: 400 }), 1);
  // The two reads run at once, so either can be told first.
  for (const read of ["figures", "errors"]) assert.match(run.said.join(), new RegExp(`reading the ${read}: no answer in 0.4s`));
  assert.deepEqual(Object.keys(sentValues(metrics)), ["a11y_fleet_error_lines_lost_total", "a11y_fleet_error_lines_waiting"]);
  await metrics.close();
});

test("the first read asks for seven days, later ones from an hour before the last good one, and one with an unread record does not move on", async () => {
  const metrics = await door();
  const plane: Plane = {};
  const run = setup(metrics.url, metrics.url, plane);
  const since = () => run.asked.filter((a) => a[0] === "errors").at(-1)![2];
  await push(run.deps);
  assert.equal(since(), new Date(NOW - LOOKBACK_MS).toISOString());
  run.clock.now = NOW + 60_000;
  plane.unread = ["jobs"];
  await push(run.deps);
  assert.equal(since(), "2026-12-27T11:00:00.000Z");
  run.clock.now = NOW + 120_000;
  plane.unread = ["sweep"];
  await push(run.deps);
  assert.equal(since(), "2026-12-27T11:00:00.000Z", "the read with the jobs unread moved nothing");
  await push(run.deps);
  assert.equal(since(), "2026-12-27T11:02:00.000Z", "a record that is asked for in full each time holds nothing back");
  run.clock.now = NOW + 30 * 24 * 3_600_000;
  await push(run.deps);
  assert.equal(since(), new Date(run.clock.now - LOOKBACK_MS).toISOString());
  await metrics.close();
});

test("how long boxes have stood idle while jobs wait grows run by run and ends at 0", async () => {
  const metrics = await door();
  const plane: Plane = { idle: 9 };
  const run = setup(metrics.url, metrics.url, plane);
  const at = async (minutes: number) => { run.clock.now = NOW + minutes * 60_000; await push(run.deps); return sentValues(metrics).a11y_fleet_idle_while_jobs_wait_seconds; };
  assert.deepEqual([await at(0), await at(1), await at(5), await at(6)], [0, 60, 300, 360]);
  assert.equal(await at(20), 0, "nothing says they stood idle through a gap");
  plane.idle = 0;
  assert.equal(await at(21), 0);
  plane.idle = 2;
  assert.equal(await at(22), 0);
  assert.deepEqual(timeIdle({ ...emptyOutbox(), idleWaiting: { since: 0, seenAt: 0 } }, 0, 1).idleWaiting, null);
  await metrics.close();
});

test("a full outbox drops the oldest lines and counts them, by number and by size", () => {
  const many = Array.from({ length: MAX_LINES + 3 }, (_, i) => line(`${i}`));
  const full = takeIn(emptyOutbox(), many, NOW);
  assert.deepEqual([full.lines.length, full.lost, full.lines[0]!.id], [MAX_LINES, 3, "3"]);
  const big = takeIn(full, [line("big", { box: "x".repeat(MAX_BYTES - 200) })], NOW);
  assert.ok(big.lines.length < 3 && big.lines.at(-1)!.id === "big");
  assert.equal(big.lost, 3 + MAX_LINES - (big.lines.length - 1));
});

test("an outbox that cannot be read is moved aside and said", () => {
  const path = join(mkdtempSync(join(tmpdir(), "fleet-outbox-")), "outbox.json");
  writeFileSync(path, "{half");
  const said: string[] = [];
  assert.deepEqual(loadOutbox(path, (text) => said.push(text)), emptyOutbox());
  assert.ok(existsSync(`${path}.unreadable`));
  assert.equal(said.length, 1);
});

test("with no monitoring address nothing is read or sent, and only that setting is read from the host file", async () => {
  const run = setup(null, "http://127.0.0.1:1");
  assert.equal(await push(run.deps), 0);
  assert.deepEqual(run.asked, []);
  assert.match(run.said.join(), /nothing is sent/);
  const file = join(run.dir, "host.json");
  writeFileSync(file, JSON.stringify({ secret: "s", tickets: { monitoring: { metrics: "http://127.0.0.1:8428/" } } }));
  assert.equal(metricsAddress(file), "http://127.0.0.1:8428");
  writeFileSync(file, JSON.stringify({ tickets: {} }));
  assert.equal(metricsAddress(file), null);
});

test("--print shows what would be sent, and sends and writes nothing", async () => {
  const run = setup("http://127.0.0.1:1", "http://127.0.0.1:1", { errors: [line("a")], idle: 2 });
  assert.equal(await print(run.deps), 0);
  assert.equal(run.said[0], "a11y_fleet_idle_boxes_while_jobs_wait{} 2");
  assert.match(run.said[1]!, /error=memory-low/);
  assert.ok(!existsSync(run.deps.outboxPath) && !existsSync(run.deps.recordPath));
});

test("this host's own `fleet` copy goes out with the figures", async () => {
  const metrics = await door();
  const run = setup(metrics.url, metrics.url);
  writeFileSync(run.deps.cliStatePath, JSON.stringify({ copy: "fleet-cli", head: "x", target: "y", behindSince: new Date(NOW - 7 * 60_000).toISOString(),
    failure: null, unfinishedPlayFrom: null, checkedAt: new Date(NOW).toISOString() }));
  assert.equal(await push(run.deps), 0, run.said.join());
  const sent = decode(metrics.seen.filter((s) => s.path === "/api/v1/write").at(-1)!.body);
  assert.deepEqual(sent.filter((s) => s.labels.__name__ === "a11y_fleet_copy_behind_minutes").map((s) => [s.labels.copy, s.value]), [["fleet-cli", 7]]);
  await metrics.close();
});

test("A11-1095: a line with a program says it after the reader, and one without both parts says neither", () => {
  const message = (over: Partial<ErrorLine>) => JSON.parse(logLine(line("a", over))).message as string;
  const plain = "error=memory-low box=a11y-worker-2 job=none reader=none";
  assert.equal(message({ process: "msedge.exe", processMb: 1345 }), `${plain} process=msedge.exe process_mb=1345`);
  assert.equal(message({}), plain);
  assert.equal(message({ process: "msedge.exe" }), plain);
  assert.equal(message({ processMb: 1345 }), plain);
});
