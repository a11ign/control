/**
 * `recording <pass> <page>` of the compute server's gate (A11-1228): one page's recording of a finished pass, and nothing else of the server. The gate is run as sshd runs it, over a home of the test's that
 * holds a pass laid out as dev_loop.sh keeps one.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const GATE = resolve(import.meta.dirname, "../ansible/compute/files/foresay-gate.py");
const NEW = "160.0.1.1";
const OLD = "159.0.2.2";
const OWN = ".local/share/a11ign/dev-loop-one/readings/pass-one";
const SHARED = ".local/share/a11ign/dev-loop/readings/pass-one";

type Server = { home: string; put: (path: string, text?: string) => string; ask: (asked: string) => { status: number | null; bytes: Buffer; said: string } };

const report = (...walked: string[]) => JSON.stringify({ suites: [{ suites: [{ specs: walked.map((address) => ({ title: `keyboard walk of ${address}`, tests: [{ results: [{ parallelIndex: 0 }] }] })) }] }] });

/** A pass that ended, with two browser versions: page 18100 in one batch of each and again in a repeat batch beside 18102, page 18101 in a batch of its own. Saved pages lie beside what is sent. */
function onAServer(look: (server: Server) => void, readings = OWN) {
  const home = mkdtempSync(join(tmpdir(), "foresay-recording-"));
  const put = (path: string, text = "x") => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
    return join(home, path);
  };
  const batch = (version: string, name: string, ...walked: string[]) => {
    for (const file of ["recording-7.jsonl.gz", "records-0.json", "run.json", "snapshots/page.html", "page.html"]) put(`${readings}/${version}/batches/${name}/${file}`);
    put(`${readings}/${version}/batches/${name}/report.json`, report(...walked));
  };
  try {
    put("runs/one/ended", "0\n");
    put(`${readings}/recordings.json`, JSON.stringify({ bind: "192.0.2.7" }));
    put(`${readings}/sweep-plans.json`, "{}");
    put(`${readings}/only.txt`, "18100,18101\n");
    put(`${readings}/page.html`);
    put(`${readings}/snapshots/18100.html`);
    put(`${readings}/${NEW}/page.html`);
    batch(NEW, "pages-000", "http://192.0.2.7:18100/");
    batch(NEW, "pages-001", "http://192.0.2.7:18101/", "http://elsewhere.example:18100/");
    batch(NEW, "repeat-000", "http://capture-host:18100/", "http://capture-host:18102/");
    batch(OLD, "pages-000", "http://192.0.2.7:18100/");
    const ask = (asked: string) => {
      const { status, stdout, stderr } = spawnSync("python3", [GATE], { maxBuffer: 64 * 1024 * 1024, env: { ...process.env, HOME: home, SSH_ORIGINAL_COMMAND: asked } });
      return { status, bytes: stdout, said: stderr.toString() };
    };
    look({ home, put, ask });
  } finally { rmSync(home, { recursive: true, force: true }); }
}

const listed = (bytes: Buffer) => execFileSync("tar", ["-tzf", "-"], { input: bytes, encoding: "utf8" }).trim().split("\n").sort();
const read = (bytes: Buffer, file: string) => execFileSync("tar", ["-xzOf", "-", file], { input: bytes, encoding: "utf8" });

const FOLDER = "recording-one-18100";
const ofBatch = (version: string, name: string) => ["recording-7.jsonl.gz", "records-0.json", "report.json", "run.json"].map((file) => `${FOLDER}/${version}/batches/${name}/${file}`);
const OF_NEW = [...ofBatch(NEW, "pages-000"), ...ofBatch(NEW, "repeat-000")];
const OF_ALL = [`${FOLDER}/only.txt`, `${FOLDER}/recordings.json`, `${FOLDER}/sweep-plans.json`, ...OF_NEW, ...ofBatch(OLD, "pages-000")].sort();

test("one page's recording is its batches of every version, with an only.txt of that page and nothing else of the pass", () => onAServer(({ ask }) => {
  const { status, bytes, said } = ask("recording one 18100");
  assert.equal(status, 0, said);
  assert.deepEqual(listed(bytes), OF_ALL);
  assert.equal(read(bytes, `${FOLDER}/only.txt`), "18100\n");
  assert.match(said, /^foresay-gate: recording-one-18100: 0\.0 MiB before it is packed\n$/);
}));

test("with a browser version, that version's batches alone", () => onAServer(({ ask }) => {
  assert.deepEqual(listed(ask(`recording one 18100 ${NEW}`).bytes), [`${FOLDER}/only.txt`, `${FOLDER}/recordings.json`, `${FOLDER}/sweep-plans.json`, ...OF_NEW].sort());
}));

test("a pass of before each had a home of its own is found in the shared one", () => onAServer(({ ask }) => {
  assert.deepEqual(listed(ask("recording one 18100").bytes), OF_ALL);
}, SHARED));

test("what is no page of a finished pass is refused, and nothing is sent", () => onAServer(({ put, ask }) => {
  put("runs/two/log");
  put("runs/bare/ended", "0\n");
  put("secret/recordings.json", "{}");
  const refusals: Record<string, RegExp> = {
    "recording ../one 18100": /no name of a pass/, "recording one/.. 18100": /no name of a pass/, "recording nine 18100": /there is no pass nine/,
    "recording one ../x": /is no page: five/, "recording one 18100/..": /is no page: five/, "recording one $(id)": /is no page: five/,
    "recording one 18100 ..": /say recording/, "recording one 18100 batches": /say recording/, [`recording one 18100 ${NEW} ${OLD}`]: /say recording/,
    "recording one 18100 --whole": /say recording/, [`recording one 18100 --large ${NEW}`]: /say recording/, "recording one": /not asked so/,
    "recording two 18100": /is under way/, "recording bare 18100": /kept no recordings/,
    "recording one 18999": /hold no page 18999/, [`recording one 18102 ${OLD}`]: /hold no page 18102 of browser 159/, "recording one 18100 1.2.3.4": /no reading of browser/,
  };
  for (const [asked, why] of Object.entries(refusals)) {
    const { status, bytes, said } = ask(asked);
    assert.deepEqual([asked, status, bytes.length], [asked, 1, 0]);
    assert.match(said, why, asked);
  }
}));

test("a link is never followed out of the pass, whether it is a file, a batch or the index", () => onAServer(({ home, put, ask }) => {
  const secret = put("secret/records-1.json", "secret");
  put("secret/batch/report.json", report("http://192.0.2.7:18100/"));
  put("secret/batch/recording-9.jsonl.gz", "secret");
  symlinkSync(secret, join(home, OWN, NEW, "batches/pages-000/records-1.json"));
  symlinkSync(join(home, "secret/batch"), join(home, OWN, NEW, "batches/linked"));
  assert.deepEqual(listed(ask("recording one 18100").bytes), OF_ALL);
  renameSync(join(home, OWN, "recordings.json"), join(home, "secret/index.json"));
  symlinkSync(join(home, "secret/index.json"), join(home, OWN, "recordings.json"));
  assert.match(ask("recording one 18100").said, /kept no recordings/);
}));

test("a pass folder that is a link is not the pass's own, and an index that cannot be read is said so", () => onAServer(({ home, put, ask }) => {
  put(`${OWN}/recordings.json`, "{ cut");
  const cut = ask("recording one 18100");
  assert.deepEqual([cut.status, cut.bytes.length], [1, 0]);
  assert.match(cut.said, /^foresay-gate: the recordings\.json of the pass one cannot be read\n$/);
  put(`${OWN}/recordings.json`, JSON.stringify({ bind: "192.0.2.7" }));
  renameSync(join(home, OWN), join(home, "elsewhere"));
  symlinkSync(join(home, "elsewhere"), join(home, OWN));
  const linked = ask("recording one 18100");
  assert.deepEqual([linked.status, linked.bytes.length], [1, 0]);
  assert.match(linked.said, /kept no recordings/);
}));

test("a batch with no report to read is left out, and named", () => onAServer(({ put, ask }) => {
  put(`${OWN}/${NEW}/batches/crashed-000/recording-7.jsonl.gz`);
  put(`${OWN}/${NEW}/batches/crashed-001/report.json`, "{ cut");
  const { bytes, said } = ask("recording one 18100");
  assert.deepEqual(listed(bytes), OF_ALL);
  assert.match(said, /left out 160\.0\.1\.1\/crashed-000, which has no report/);
  assert.match(said, /left out 160\.0\.1\.1\/crashed-001, which has no report/);
}));

test("a batch whose report lists the page with no result did not walk it", () => onAServer(({ put, ask }) => {
  put(`${OWN}/${NEW}/batches/skipped-000/recording-7.jsonl.gz`);
  put(`${OWN}/${NEW}/batches/skipped-000/report.json`, JSON.stringify({ suites: [{ specs: [{ title: "keyboard walk of http://192.0.2.7:18100/", tests: [{ results: [] }] }] }] }));
  assert.deepEqual(listed(ask("recording one 18100").bytes), OF_ALL);
}));

test("a page whose batches keep no recording is refused", () => onAServer(({ home, ask }) => {
  rmSync(join(home, OWN, NEW, "batches/pages-001/recording-7.jsonl.gz"));
  const { status, said } = ask("recording one 18101");
  assert.equal(status, 1);
  assert.match(said, /hold no page 18101/);
}));

test("over 256 MiB the size is said and nothing is sent, unless --large", () => onAServer(({ home, ask }) => {
  truncateSync(join(home, OWN, NEW, "batches/pages-000/records-0.json"), 257 * 1024 * 1024);
  const refused = ask("recording one 18100");
  assert.deepEqual([refused.status, refused.bytes.length], [1, 0]);
  assert.match(refused.said, /recording-one-18100: 257\.0 MiB before it is packed, over the limit of 256 MiB: add --large/);
  const sent = ask("recording one 18100 --large");
  assert.equal(sent.status, 0, sent.said);
  assert.match(sent.said, /257\.0 MiB before it is packed\n$/);
  assert.deepEqual(listed(sent.bytes), OF_ALL);
  assert.equal(readFileSync(join(home, "runs/one/ended"), "utf8"), "0\n");
}));
