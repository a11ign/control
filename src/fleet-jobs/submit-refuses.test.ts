/** A11-1160: a submit that cannot do what it asks for is refused before a job is made: a field the release ignores, a page that does not answer. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, realDeps } from "./cli.ts";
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

async function submit(pages: string[], flags: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "fleet-pages-"));
  const sent = join(dir, "sent.json");
  let err = "";
  const deps = { ...realDeps(), out: () => {}, err: (text: string) => { err += text; }, standingForMs: 0,
    transport: ([command]: string[]) => ({ file: "sh", args: ["-c", command === "submit" ? 'cat > "$0"; echo \'{"id":"fj-20261230T120000Z-000000"}\'' : "exit 1", sent] }) };
  const exit = await main(["capture", "submit", ...pages.flatMap((page) => ["--pages", page]), "--boxes", "1", "--label", "A11-1160", ...flags], deps);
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
