// A11-827: the install server on 8099 served a four-month-old copy and no pins manifest, and nothing said so. Every reading here goes through injected readers,
// so no test touches the port or GitHub; the last two read the unit and the play this repository ships.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { installServerDrift, report, KIND, SERVED_FILES, type Readers, type Served } from "./install-server-drift.ts";
import { VERDICT, deriveShippedUnits, exitCodeFor } from "./control-unit-drift.ts";

const MAIN: Record<string, string> = {
  "deploy-pins.json": "{\"node\":{}}\n",
  "bootstrap-windows-worker.ps1": "Write-Host current\n",
  "first-boot.cmd": "@echo off\nrem first boot\n",
};
const KEY = "ssh-ed25519 AAAA operator\n";
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A server holding `main`'s files (the .cmd as CRLF, as it is served), with `changed` laid over it: a string body, a status, or a thrown error. */
function readers(changed: Record<string, string | number | Error> = {}, fromMain: Readers["fromMain"] = ({ path }) => Buffer.from(MAIN[nameOf(path)])): Readers {
  const held: Record<string, string> = { ...MAIN, "first-boot.cmd": MAIN["first-boot.cmd"].replaceAll("\n", "\r\n"), "operator-key.pub": KEY };
  return {
    fromMain,
    wait: async () => undefined,
    served: async (file): Promise<Served> => {
      const answer = changed[file] ?? held[file];
      if (answer instanceof Error) throw answer;
      return typeof answer === "number" ? { status: answer, body: Buffer.from("no") } : { status: 200, body: Buffer.from(answer) };
    },
  };
}
const found = async (from: Readers) => (await installServerDrift(from)).findings.map(({ file, kind }) => `${file} ${kind}`);
const refused = () => new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });

test("a server holding main's files is CLEAN, with first-boot.cmd written CRLF", async () => {
  const reading = await installServerDrift(readers());
  assert.equal(reading.verdict, VERDICT.CLEAN);
  assert.deepEqual(reading.findings, []);
  assert.equal(exitCodeFor(reading), 0);
});

test("the 2026-12-22 server: an old script and no pins manifest is DRIFT, exit 1, naming both", async () => {
  const reading = await installServerDrift(readers({ "bootstrap-windows-worker.ps1": "Write-Host august\n", "deploy-pins.json": 404 }));
  assert.equal(reading.verdict, VERDICT.DRIFT);
  assert.equal(exitCodeFor(reading), 1);
  assert.deepEqual(reading.findings, [{ file: "deploy-pins.json", kind: KIND.MISSING }, { file: "bootstrap-windows-worker.ps1", kind: KIND.DIFFERS }]);
  assert.match(report(reading), /missing deploy-pins\.json/);
});

test("stale pins and a stale .cmd differ; the line-ending allowance is for the .cmd alone", async () => {
  assert.deepEqual(await found(readers({ "deploy-pins.json": "{}\n" })), ["deploy-pins.json differs"]);
  assert.deepEqual(await found(readers({ "first-boot.cmd": "@echo off\r\nrem old\r\n" })), ["first-boot.cmd differs"]);
  assert.deepEqual(await found(readers({ "bootstrap-windows-worker.ps1": "Write-Host current\r\n" })), ["bootstrap-windows-worker.ps1 differs"]);
});

test("a refused connection is not-serving, for every file", async () => {
  const down = Object.fromEntries(SERVED_FILES.map(({ file }) => [file, refused()]));
  assert.deepEqual(await found(readers(down)), SERVED_FILES.map(({ file }) => `${file} ${KIND.NOT_SERVING}`));
});

/** A server that refuses its first `times` requests, then answers as `main`; `waited` adds up what the reading slept. */
function restarting(times: number) {
  const from = readers();
  const state = { left: times, waited: 0 };
  const served: Readers["served"] = async (file) => {
    if (state.left > 0) { state.left -= 1; throw refused(); }
    return from.served(file);
  };
  return { state, readers: { ...from, served, wait: async (ms: number) => { state.waited += ms; } } };
}

test("a reading that lands in the unit's planned restart waits it out and is CLEAN", async () => {
  const restart = restarting(5);
  assert.equal((await installServerDrift(restart.readers)).verdict, VERDICT.CLEAN);
  assert.ok(restart.state.waited > 65_000, `waited ${restart.state.waited} ms, longer than RestartSec plus the 60 s fetch`);
});

test("a dead server is not-serving, and the wait for it is spent once, not once a file", async () => {
  const dead = restarting(Number.POSITIVE_INFINITY);
  assert.equal((await installServerDrift(dead.readers)).findings.length, SERVED_FILES.length);
  assert.equal(dead.state.waited, 75_000);
});

test("any other network error, and a main that cannot be read, is CANNOT_TELL and never clean", async () => {
  const timedOut = await installServerDrift(readers({ "deploy-pins.json": new Error("The operation was aborted due to timeout") }));
  assert.equal(timedOut.verdict, VERDICT.CANNOT_TELL);
  assert.match(timedOut.reason ?? "", /deploy-pins\.json: port 8099 could not be read: .*timeout/);
  assert.equal(exitCodeFor(timedOut), 2);
  const noGithub = await installServerDrift(readers({}, () => { throw new Error("gh: HTTP 502"); }));
  assert.equal(noGithub.verdict, VERDICT.CANNOT_TELL);
  assert.match(report(noGithub), /CANNOT_TELL: .*HTTP 502/);
});

test("a finding made beside an unread file stays made, and the reason still names the unread one", async () => {
  const reading = await installServerDrift(readers({ "deploy-pins.json": 404 }, () => { throw new Error("gh: HTTP 502"); }));
  assert.equal(reading.verdict, VERDICT.DRIFT);
  assert.deepEqual(reading.findings, [{ file: "deploy-pins.json", kind: KIND.MISSING }]);
  assert.match(reading.reason ?? "", /bootstrap-windows-worker\.ps1: gh: HTTP 502/);
});

test("operator-key.pub must be a public key: a private key, or anything else, is a finding", async () => {
  for (const body of ["-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n", "<html></html>"]) {
    assert.deepEqual(await found(readers({ "operator-key.pub": body })), [`operator-key.pub ${KIND.NOT_A_PUBLIC_KEY}`]);
  }
});

const ANSIBLE = fileURLToPath(new URL("../ansible/", import.meta.url));

test("the unit follows main before it serves and restarts itself, so the copy it took at start cannot stay old", () => {
  const unit = readFileSync(`${ANSIBLE}files/a11y-bootstrap.service`, "utf8");
  assert.match(unit, /^ExecStartPre=-.*timeout 60 git fetch .*origin\/main && git merge --ff-only --quiet origin\/main'$/m);
  assert.match(unit, /^WorkingDirectory=\/root\/fleet-bootstrap$/m);
  assert.match(unit, /^ExecStart=\/bin\/bash \/root\/fleet-bootstrap\/src\/provisioning\/bare-metal\/serve-bootstrap\.sh .* 8099$/m);
  assert.match(unit, /^RuntimeMaxSec=600$/m);
  assert.match(unit, /^Restart=always$/m);
});

test("a control play ships the unit, so control-unit-drift compares it", () => {
  const playbooks = readdirSync(ANSIBLE).filter((name) => name.endsWith(".yml")).map((name) => readFileSync(`${ANSIBLE}${name}`, "utf8"));
  const derived = deriveShippedUnits({ playbooks: () => playbooks });
  assert.ok("units" in derived && derived.units.includes("a11y-bootstrap.service"), JSON.stringify(derived));
});
