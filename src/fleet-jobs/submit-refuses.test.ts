/** A11-1160: a submit that cannot do what it asks for is refused before a job is made: a field the release ignores, a page that does not answer. */
import { test } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo, createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, realDeps } from "./cli.ts";
import type { Deps } from "./cli.ts";
import { connectOnce, hostNetworkRefusal } from "./host-network.ts";
import type { HostNetwork } from "./host-network.ts";
import { askPage, pagesRefusal } from "./page-answers.ts";
import { DEFAULT_BODY, checkFields, fieldsIn } from "./request-fields.ts";

const TRIAL = { version: "0.42.0" };
const LIST = { list: ["url", "steps", "pressEnd", "reuseBrowser", "reuseScreenReader"] };
const never = async () => { throw new Error("must not be asked"); };
const trialWith = (body: Record<string, unknown>, trialFields: Parameters<typeof checkFields>[1]["trialFields"]) =>
  checkFields({ body: { ...DEFAULT_BODY, ...body }, trial: TRIAL }, { trialFields, pinned: never, pinnedVersion: () => "0.30.7" });

test("a field the release does not take is refused, naming the field and the version", async () => {
  await assert.rejects(trialWith({ maxMs: 640000, pressEnd: "signals" }, LIST), /nvda-worker@0\.42\.0 does not take maxMs: it would ignore it, so no job was made/);
  await assert.rejects(trialWith({ maxMs: 1, colour: 2 }, LIST), /does not take maxMs, colour: it would ignore them/);
});

test("a release that gives no list is said to be unknown, and the job goes on", async () => {
  assert.match(await trialWith({ maxMs: 640000 }, { unknown: "it gives no list of the fields it takes" }), /nvda-worker@0\.42\.0 is not known to take maxMs: it gives no list/);
});

test("a field that is accepted and changes nothing passes without a word", async () => {
  assert.equal(await trialWith({ reuseBrowser: false, reuseScreenReader: false }, LIST), "");
});

test("a job without a trial is held to the pinned release, and one with only submit's own fields asks for no release", async () => {
  const pinned = { trialFields: null, pinned: async () => LIST, pinnedVersion: () => "0.30.7" };
  await assert.rejects(checkFields({ body: { maxMs: 1 } }, pinned), /nvda-worker@0\.30\.7 does not take maxMs/);
  assert.equal(await checkFields({ body: { ...DEFAULT_BODY, probeTables: true } }, { ...pinned, pinned: never }), "");
  assert.equal(await checkFields({}, { ...pinned, pinned: never }), "", "a job of cases has no body of its own");
});

test("the list is read from the unpacked release's own file, and a release without the file, or with none in it, is unknown", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-fields-"));
  const release = (name: string, text: string | null) => {
    const root = join(dir, name);
    mkdirSync(join(root, "dist"), { recursive: true });
    if (text !== null) writeFileSync(join(root, "dist", "request-fields.mjs"), text);
    return fieldsIn(root);
  };
  try {
    assert.deepEqual(await release("lists", 'export const CAPTURE_REQUEST_FIELDS = ["url", "steps"];'), { list: ["url", "steps"] });
    assert.deepEqual(await release("older", null), { unknown: "it gives no list of the fields it takes" });
    assert.deepEqual(await release("empty", "export const CAPTURE_REQUEST_FIELDS = [];"), { unknown: "its list of fields is empty" });
    assert.match((await release("broken", "export const = ;") as { unknown: string }).unknown, /could not be read/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** The REAL `askPage` and `main` against a server that answers `/ok` with 200, `/gone` with 404, and `/silent` never. */
async function withPages(run: (base: string) => Promise<void>) {
  const server = createServer((req, res) => {
    if (req.url === "/silent") return;
    res.writeHead(req.url === "/ok" ? 200 : 404).end("x");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally {
    server.closeAllConnections();
    server.close();
  }
}

// No test opens a connection to the internet: a page served here is submitted as on a healthy host unless a test says otherwise.
const QUIET: HostNetwork = { connect: async () => {}, ownAddresses: () => [], resolve: async () => [] };

const submit = (pages: string[], flags: string[] = [], more: Partial<Deps> = {}) =>
  submitArgs([...pages.flatMap((page) => ["--pages", page]), ...flags], more);

async function submitArgs(args: string[], more: Partial<Deps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fleet-pages-"));
  const sent = join(dir, "sent.json");
  let err = "";
  const deps: Deps = { ...realDeps(), hostNetwork: QUIET, out: () => {}, err: (text: string) => { err += text; }, standingForMs: 0,
    transport: ([command]: string[]) => ({ file: "sh", args: ["-c", command === "submit" ? 'cat > "$0"; echo \'{"id":"fj-20261230T120000Z-000000"}\'' : "exit 1", sent] }) };
  const exit = await main(["capture", "submit", ...args, "--boxes", "1", "--label", "A11-1160"], { ...deps, ...more });
  const made = existsSync(sent);
  rmSync(dir, { recursive: true, force: true });
  return { exit, err, made };
}

test("a page that answers 404 makes no job and is named with its status; --allow-unreachable makes the job", async () => {
  await withPages(async (base) => {
    const refused = await submit([`${base}/ok`, `${base}/gone`]);
    assert.equal(refused.made, false);
    assert.equal(refused.exit, 2);
    assert.match(refused.err, new RegExp(`1 of 2 pages cannot be captured, so no job was made:\n  ${base}/gone answered 404\n`));
    assert.equal(refused.err.includes(`${base}/ok`), false);
    assert.equal((await submit([`${base}/gone`], ["--allow-unreachable"])).made, true);
    assert.equal((await submit([`${base}/ok`])).made, true);
  });
});

test("a page that never answers is refused after the limit, and one nothing listens on at once", async () => {
  await withPages(async (base) => {
    assert.equal(await askPage(`${base}/silent`, 200), "did not answer within 0.2 s");
    assert.equal(await askPage(`${base}/ok`), null);
  });
  assert.match(await askPage("http://127.0.0.1:1/") ?? "", /^did not answer \(/);
});

test("every bad page is named, in the order given, and each is asked once", async () => {
  const pages = Array.from({ length: 40 }, (_, i) => `p${i}`);
  const asked: string[] = [];
  const refusal = await pagesRefusal(pages, async (page) => { asked.push(page); return Number(page.slice(1)) % 20 === 3 ? "answered 500" : null; });
  assert.deepEqual([...asked].sort(), [...pages].sort());
  assert.match(refusal ?? "", /2 of 40 pages[^\n]*\n {2}p3 answered 500\n {2}p23 answered 500\n/);
});

/** A11-1241: a job whose pages this host serves is not made while this host loses connections. `took` is each connection's time in ms on a stand-in clock; an error is one that failed. */
function network(took: (number | Error)[], more: Partial<HostNetwork> = {}) {
  let clock = 0;
  let tried = 0;
  const connect = async () => {
    const next = took[tried] ?? 10;
    tried += 1;
    if (next instanceof Error) throw next;
    clock += next;
  };
  return { deps: { hostNetwork: { ...QUIET, connect, ...more }, now: () => clock, askPage: async () => null }, tried: () => tried };
}

const HERE = "http://127.0.0.1:18100/";

test("a page this host serves is not submitted while a connection fails or takes a second, whatever --allow-unreachable says", async () => {
  for (const [bad, said] of [[new Error("connect ETIMEDOUT"), /connection 3 failed \(connect ETIMEDOUT\)/], [1000, /connection 3 took 1\.000 s/]] as const) {
    const stand = network([10, 10, bad]);
    const refused = await submit([HERE], ["--allow-unreachable"], stand.deps);
    assert.deepEqual([refused.made, refused.exit, stand.tried()], [false, 2, 3]);
    assert.match(refused.err, said);
    assert.match(refused.err, /one that fails or takes 1 s or more refuses/);
    assert.match(refused.err, /this host serves the pages \(127\.0\.0\.1\) and is losing network connections, so no job was made: of 20 new connections to github\.com:443/);
  }
});

test("a healthy host submits after 20 quick connections, the slowest just under a second", async () => {
  const stand = network([999]);
  const sent = await submit([HERE], [], stand.deps);
  assert.deepEqual([sent.made, sent.exit, stand.tried()], [true, 0, 20]);
});

test("live pages are submitted without a connection being tried", async () => {
  const stand = network([new Error("down")], { ownAddresses: () => ["192.0.2.7"], resolve: async () => ["198.51.100.1"] });
  const sent = await submit(["https://www.example.test/", "http://192.0.2.8/"], [], stand.deps);
  assert.deepEqual([sent.made, stand.tried()], [true, 0]);
  assert.equal(await hostNetworkRefusal(["not a url"], stand.deps.hostNetwork, stand.deps.now), null, "an address that is no URL has no host");
});

test("loopback, an own address and a name that resolves to either are this host, among live pages too", async () => {
  const names: Record<string, string[]> = { "to-loopback.test": ["127.0.1.1"], "to-own.test": ["192.0.2.7"] };
  const more = { ownAddresses: () => ["192.0.2.7", "fd00::7"], resolve: async (name: string) => names[name] ?? [] };
  for (const host of ["127.0.0.2", "[::1]", "192.0.2.7", "[fd00::7]", "to-loopback.test", "to-own.test"]) {
    const refused = await submit(["https://www.example.test/", `http://${host}:18100/`], [], network([new Error("down")], more).deps);
    assert.equal(refused.made, false, host);
  }
});

test("a name that does not resolve is not taken for this host", async () => {
  const stand = network([new Error("down")], { resolve: async () => { throw new Error("ENOTFOUND"); } });
  assert.equal((await submit(["http://nowhere.test/"], [], stand.deps)).made, true);
});

test("a name that only looks like a loopback address is not this host", async () => {
  const stand = network([new Error("down")], { resolve: async () => ["198.51.100.1"] });
  assert.equal((await submit(["http://127.example.test/"], [], stand.deps)).made, true);
});

test("a name that is not resolved within the limit is not waited for, and is not this host", async () => {
  const stand = network([new Error("down")], { resolve: () => new Promise(() => {}) });
  assert.equal(await hostNetworkRefusal(["http://slow.test/"], stand.deps.hostNetwork, stand.deps.now, 10), null);
});

test("a name resolved within the limit, if not at once, is read", async () => {
  const stand = network([new Error("down")], { resolve: () => new Promise((done) => setTimeout(() => done(["127.0.0.1"]), 20)) });
  assert.match(await hostNetworkRefusal(["http://late.test/"], stand.deps.hostNetwork, stand.deps.now, 2000) ?? "", /late\.test/);
});

test("a connection that is not made within the limit is given up", async () => {
  const opened: unknown[] = [];
  const silent = (options: unknown) => {
    opened.push(options);
    const socket = new EventEmitter() as EventEmitter & { destroy: (error?: Error) => void };
    socket.destroy = (error) => { if (error) socket.emit("error", error); };
    return socket;
  };
  await assert.rejects(connectOnce("example.test", 8443, 5, silent as unknown as typeof createConnection), /no connection within 5 ms/);
  assert.deepEqual(opened, [{ host: "example.test", port: 8443 }]);
});

test("a job of cases is checked as a job of pages is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-cases-"));
  const cases = join(dir, "cases.json");
  writeFileSync(cases, JSON.stringify({ cases: [{ id: "c", url: HERE, body: {} }] }));
  try {
    const refused = await submitArgs(["--cases", cases], network([new Error("down")]).deps);
    assert.deepEqual([refused.made, refused.exit], [false, 2]);
    assert.match(refused.err, /this host serves the pages/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the real command asks the real network", async () => {
  const { hostNetwork } = realDeps();
  assert.equal(hostNetwork.connect, connectOnce);
  assert.ok(hostNetwork.ownAddresses().includes("127.0.0.1"));
  assert.ok((await hostNetwork.resolve("localhost")).some((address) => address === "127.0.0.1" || address === "::1"));
});

test("a connection that is made resolves, and one that nothing takes is rejected", async () => {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await connectOnce("127.0.0.1", port);
  await new Promise((done) => server.close(done));
  await assert.rejects(connectOnce("127.0.0.1", port), /ECONNREFUSED/);
});
