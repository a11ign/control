/** A11-673: a trial is a candidate worker release on named boxes, for one run. The decisions are pure, and the release is read through injected npm. */
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { parseOwner, parseTrialSpec, readyTrialBoxes, subsetWarning, trialBoxRefusal, trialBoxesRefusal, trialOf, trialTargets } from "./trial.ts";
import { candidatePins, trialFromStaged, trialOfRelease } from "./trial-release.ts";
import { submitRefusal, withResolvedTrial } from "./remote.ts";
import { renderView, viewJob } from "./view.ts";
import { main as cliMain, realDeps } from "./cli.ts";
import type { Transport } from "./cli.ts";
import type { DeployPins } from "../layer-pins.ts";

const TRIAL = { layer: "nvda-worker" as const, package: "@a11ign/screenreader-worker", version: "0.19.0", code: "trialcode0019" };

test("a trial spec is the worker layer at an exact release, and nothing else", () => {
  assert.deepEqual(parseTrialSpec("nvda-worker@0.19.0"), { layer: "nvda-worker", version: "0.19.0" });
  for (const bad of ["screenreader-fleet@0.19.0", "nvda-worker", "nvda-worker@", "nvda-worker@0.19", "nvda-worker@^0.19.0", "nvda-worker@0.19.0; rm -rf /", "@0.19.0", undefined]) {
    assert.ok("refusal" in parseTrialSpec(bad), String(bad));
  }
});

test("a trial deploy takes any number of named boxes in the inventory, with no cap (A11-731)", () => {
  const boxes = Array.from({ length: 16 }, (_, i) => `a11y-worker-${i + 2}`);
  assert.equal(trialBoxesRefusal(boxes, boxes), null, "sixteen boxes: the old cap was eight");
  assert.equal(trialBoxesRefusal(["a11y-worker-6"], boxes), null);
  assert.match(trialBoxesRefusal(undefined, boxes) ?? "", /names no box/);
  assert.match(trialBoxesRefusal([], boxes) ?? "", /names no box/);
  assert.match(trialBoxesRefusal(["a11y-worker-6", "a11y-worker-99"], boxes) ?? "", /not boxes in the inventory: a11y-worker-99/);
});

test("with no --limit a trial goes to every ready box; busy, warming and unreachable boxes are left out and named with their state (A11-731)", () => {
  const probes = [{ name: "w2", state: "ready" }, { name: "w3", state: "busy" }, { name: "w4", state: "ready" }, { name: "w5", state: "warming" }, { name: "w6", state: "unreachable" }];
  assert.deepEqual(readyTrialBoxes(probes), { boxes: ["w2", "w4"], leftOut: [{ name: "w3", state: "busy" }, { name: "w5", state: "warming" }, { name: "w6", state: "unreachable" }] });
});

test("no ready box at all is a refusal that names each box's state (A11-731)", () => {
  const refusal = readyTrialBoxes([{ name: "w2", state: "busy" }, { name: "w3", state: "unreachable" }]);
  assert.ok("refusal" in refusal);
  assert.match(refusal.refusal, /no box is ready.*w2 busy, w3 unreachable/);
});

test("a trial on a subset prints a WARNING naming the ready boxes it leaves out, and none when it takes them all (A11-731)", () => {
  assert.equal(subsetWarning({ chosen: ["w2", "w3"], ready: ["w2", "w3", "w4", "w5"] }), "WARNING: trial on 2 of 4 ready boxes; left out: w4, w5");
  assert.equal(subsetWarning({ chosen: ["w2", "w3"], ready: ["w2", "w3"] }), null);
});

test("trialTargets: no --limit is every ready box; --limit is a subset with the warning; an unknown box or no ready box is refused (A11-732)", () => {
  const probes = [{ name: "w2", state: "ready" }, { name: "w3", state: "busy" }, { name: "w4", state: "ready" }];
  assert.deepEqual(trialTargets({ limit: undefined, probes }), { boxes: ["w2", "w4"], warning: null, leftOut: [{ name: "w3", state: "busy" }] });
  const subset = trialTargets({ limit: ["w2"], probes });
  assert.ok(!("refusal" in subset));
  assert.deepEqual(subset.boxes, ["w2"]);
  assert.equal(subset.warning, "WARNING: trial on 1 of 2 ready boxes; left out: w4");
  assert.match((trialTargets({ limit: ["w9"], probes }) as { refusal: string }).refusal, /not boxes in the inventory: w9/);
  assert.match((trialTargets({ limit: undefined, probes: [{ name: "w3", state: "busy" }] }) as { refusal: string }).refusal, /no box is ready/);
});

test("an owner is a ticket key, and anything else is refused (A11-731)", () => {
  assert.deepEqual(parseOwner("A11-731"), { owner: "A11-731" });
  for (const bad of ["", "731", "A11", "A11-", "a b-1", "A11-731; rm -rf /", undefined, 5]) assert.ok("refusal" in parseOwner(bad), String(bad));
});

test("a box may take a trial job only when it serves the trial's code and differs in nothing but the worker code", () => {
  const ok = (over: Partial<Parameters<typeof trialBoxRefusal>[0]> = {}) => trialBoxRefusal({ box: "w2", fields: ["Worker code"], code: TRIAL.code, trial: TRIAL, ...over });
  assert.equal(ok(), null);
  assert.equal(ok({ fields: [] }), null, "the hourly record may not know a box deployed a minute ago, and the box's own /health is the proof");
  assert.match(ok({ fields: ["Worker code", "Edge"] }) ?? "", /more than the worker code \(Edge\)/);
  assert.match(ok({ fields: ["Windows"] }) ?? "", /more than the worker code \(Windows\)/);
  assert.match(ok({ code: "manifestcode15" }) ?? "", /serves worker code manifestcode15, not the trial's trialcode0019/);
  assert.match(ok({ code: null }) ?? "", /serves worker code unread/);
});

test("a trial read from a request file is whole or it is none", () => {
  assert.deepEqual(trialOf(TRIAL), TRIAL);
  for (const bad of [null, undefined, "x", {}, { ...TRIAL, code: "" }, { ...TRIAL, version: "0.19" }, { ...TRIAL, layer: "screenreader-fleet" }, { ...TRIAL, package: 5 }]) assert.equal(trialOf(bad), null, JSON.stringify(bad));
});

const PINS: DeployPins = { layers: {
  "nvda-worker": { package: "@a11ign/screenreader-worker", version: "0.15.0", integrity: "sha512-old", path: "packages/nvda-worker", remote: "https://example.test/worker" },
  "screenreader-fleet": { package: "@a11ign/screenreader-fleet", version: "0.11.0", integrity: "sha512-fleet", path: "packages/fleet", remote: "https://example.test/fleet" },
} };

test("the candidate's pins swap the worker release and its integrity for the registry's, and touch no other layer", () => {
  const view = (spec: string) => ({ integrity: `sha512-of-${spec}` });
  const candidate = candidatePins({ version: "0.19.0", pins: PINS, view });
  assert.ok(!("refusal" in candidate));
  const { pins } = candidate as { pins: DeployPins };
  assert.equal(pins.layers["nvda-worker"]!.version, "0.19.0");
  assert.equal(pins.layers["nvda-worker"]!.integrity, "sha512-of-@a11ign/screenreader-worker@0.19.0");
  assert.deepEqual(pins.layers["screenreader-fleet"], PINS.layers["screenreader-fleet"]);
  assert.equal(PINS.layers["nvda-worker"]!.version, "0.15.0", "the manifest's own object is not edited");
});

test("a release npm does not publish is refused before anything is fetched", async () => {
  let packed = 0;
  const refusal = await trialOfRelease("9.9.9", { pins: PINS, view: () => ({ refusal: "npm does not publish it" }), pack: () => { packed += 1; return { failed: "no" }; } });
  assert.deepEqual(refusal, { refusal: "npm does not publish it" });
  assert.equal(packed, 0);
});

test("a tarball that is not the registry's digest is refused, and a good one answers with the code the release states", async () => {
  const view = () => ({ integrity: "sha512-expected" });
  const bad = await trialOfRelease("0.19.0", { pins: PINS, view, pack: () => ({ tarball: "/x.tgz" }), read: () => new TextEncoder().encode("not the release"), extract: () => null });
  assert.match((bad as { refusal: string }).refusal, /is not the release deploy-pins\.json pins/);
  const fromStaged = await trialFromStaged({ version: "0.19.0", pkg: "@a11ign/screenreader-worker", dir: "/x", codeOf: async () => "trialcode0019" });
  assert.deepEqual(fromStaged, TRIAL);
  const broken = await trialFromStaged({ version: "0.19.0", pkg: "@a11ign/screenreader-worker", dir: "/x", codeOf: async () => { throw new Error("no code-version.mjs"); } });
  assert.match((broken as { refusal: string }).refusal, /could not say its worker code: no code-version.mjs/);
});

test("withResolvedTrial replaces the spec by the release's own code, drops a trial the CLI sent itself, and leaves a job without one alone", async () => {
  const sent = JSON.stringify({ label: "A11-673", trialSpec: "nvda-worker@0.19.0", trial: { ...TRIAL, code: "forged" }, boxes: { kind: "named", names: ["w2", "w3"] } });
  const out = JSON.parse(await withResolvedTrial(sent, async () => TRIAL));
  assert.deepEqual(out.trial, TRIAL);
  assert.equal(out.trialSpec, undefined);
  const forged = JSON.stringify({ label: "A11-673", boxes: { kind: "named", names: ["w2", "w3"] }, trial: TRIAL });
  assert.equal(JSON.parse(await withResolvedTrial(forged, async () => { throw new Error("must not be asked"); })).trial, undefined, "a trial with no spec to resolve is not the plane's reading, so it is dropped");
  const plain = JSON.stringify({ label: "A11-673", boxes: { kind: "ready" } });
  assert.equal(await withResolvedTrial(plain, async () => { throw new Error("must not be asked"); }), plain);
  await assert.rejects(withResolvedTrial(sent, async () => ({ refusal: "npm does not publish it" })), /npm does not publish it/);
  await assert.rejects(withResolvedTrial(JSON.stringify({ trialSpec: "nvda-worker@latest" }), async () => TRIAL), /exact x\.y\.z/);
});

const SUBMIT = { label: "A11-673", pages: ["https://x.test/a"], boxes: { kind: "named" as const, names: ["w2", "w3"] }, passes: 2, body: { steps: 600 }, freeze: null, submittedBy: "t@h" };
const NOW = Date.parse("2026-12-17T12:00:00Z");

test("a submit with a trial takes names, a count or `ready`, and needs a release that was resolved to a code (A11-731)", () => {
  const check = (over: object) => submitRefusal({ ...SUBMIT, ...over }, { now: NOW, known: null });
  assert.equal(check({ trial: TRIAL }), null);
  assert.equal(check({ trial: TRIAL, boxes: { kind: "ready" } }), null);
  assert.equal(check({ trial: TRIAL, boxes: { kind: "count", count: 2 } }), null);
  assert.match(check({ trialSpec: "nvda-worker@0.19.0" }) ?? "", /was not resolved to a release's code/);
  assert.match(check({ trial: { ...TRIAL, code: "" } }) ?? "", /not a layer, package, exact version and worker code/);
  assert.match(check({ trial: TRIAL, cases: [], groups: {} }) ?? "", /a job of cases takes no --trial/);
});

test("fleet capture submit --trial sends the spec and the named boxes, and accepts a count or `ready` as well (A11-731)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trial-cli-"));
  const sentFile = join(dir, "sent.json");
  const transport: Transport = () => ({ file: process.execPath, args: ["-e", `const sent = require("fs").readFileSync(0, "utf8"); if (sent) require("fs").writeFileSync(${JSON.stringify(sentFile)}, sent); process.stdout.write('{"id":"fj-x"}')`] });
  const run = async (args: string[]) => {
    const err: string[] = [];
    const code = await cliMain(["capture", "submit", "--pages", "https://x.test/a", "--label", "A11-673", "--passes", "2", ...args],
      { ...realDeps(), askPage: async () => null, transport, out: () => {}, err: (text: string) => { err.push(text); }, readFile: () => "https://x.test/a", submitter: () => "t@h" });
    return { code, err: err.join("") };
  };
  try {
    const ok = await run(["--boxes", "w2,w3", "--trial", "nvda-worker@0.19.0"]);
    assert.equal(ok.code, 0, ok.err);
    const sent = JSON.parse(readFileSync(sentFile, "utf8"));
    assert.equal(sent.trialSpec, "nvda-worker@0.19.0");
    assert.deepEqual(sent.boxes, { kind: "named", names: ["w2", "w3"] });
    rmSync(sentFile);
    for (const [boxes, kind] of [["2", "count"], ["ready", "ready"]]) {
      rmSync(sentFile, { force: true });
      const accepted = await run(["--boxes", boxes, "--trial", "nvda-worker@0.19.0"]);
      assert.equal(accepted.code, 0, accepted.err);
      const sentNow = JSON.parse(readFileSync(sentFile, "utf8"));
      assert.equal(sentNow.boxes.kind, kind);
      assert.equal(sentNow.trialSpec, "nvda-worker@0.19.0");
    }
    assert.match((await run(["--boxes", "w2,w3", "--trial", "nvda-worker@next"])).err, /exact x\.y\.z/);
    const plain = await run(["--boxes", "w2,w3"]);
    assert.equal(plain.code, 0);
    assert.equal(JSON.parse(readFileSync(sentFile, "utf8")).trialSpec, undefined, "a job without --trial carries none");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("fleet job status says the trial, in its JSON and in its lines, and says nothing for a job without one", () => {
  const request = { version: 1 as const, id: "fj-20261217T120000Z-aaaaaa", ...SUBMIT, submittedAt: "2026-12-17T12:00:00.000Z" };
  const view = (trial?: typeof TRIAL) => viewJob({ request: { ...request, ...(trial ? { trial } : {}) }, state: null, cancelled: false, beat: null, now: NOW });
  assert.deepEqual(view(TRIAL).trial, TRIAL);
  assert.ok(renderView(view(TRIAL)).includes("trial: @a11ign/screenreader-worker@0.19.0 (worker code trialcode0019)"));
  assert.equal(view().trial, null);
  assert.equal(renderView(view()).some((line) => line.startsWith("trial:")), false);
});

// ---------------------------------------------------------------------------------------------------------
// A11-813: a trial may name the NVDA version its release's guidepup brings.

const NVDA_TRIAL = { ...TRIAL, nvda: "2026.3.2" };

test("A11-813: a box on a trial that names an NVDA may differ in the worker code and NVDA, and its own /health must say that NVDA", () => {
  const ok = (over: Partial<Parameters<typeof trialBoxRefusal>[0]> = {}) =>
    trialBoxRefusal({ box: "w2", fields: ["Worker code", "NVDA"], code: TRIAL.code, nvda: "2026.3.2", trial: NVDA_TRIAL, ...over });
  assert.equal(ok(), null);
  assert.equal(ok({ fields: [] }), null, "the hourly record may not know the box yet");
  assert.match(ok({ nvda: "2026.1.1" }) ?? "", /w2 runs NVDA 2026\.1\.1, not the trial's 2026\.3\.2/, "also when the drift record says nothing of NVDA");
  assert.match(ok({ fields: ["Worker code"], nvda: undefined }) ?? "", /runs NVDA unread/);
  assert.match(ok({ fields: ["Worker code", "NVDA", "Edge"] }) ?? "", /more than the worker code and NVDA \(Edge\)/);
  assert.match(ok({ code: "manifestcode15" }) ?? "", /serves worker code manifestcode15/);
});

test("A11-813: a trial without an NVDA still refuses a box that differs in NVDA", () => {
  assert.match(trialBoxRefusal({ box: "w2", fields: ["Worker code", "NVDA"], code: TRIAL.code, nvda: "2026.3.2", trial: TRIAL }) ?? "", /\(NVDA\)/);
});

test("A11-813: the NVDA of a trial is read back whole from a request file, and a malformed one makes the trial none", () => {
  assert.deepEqual(trialOf(NVDA_TRIAL), NVDA_TRIAL);
  assert.equal(trialOf({ ...TRIAL, nvda: "latest" }), null);
  assert.equal(trialOf({ ...TRIAL, nvda: "2026.3.2; id" }), null);
});

test("A11-813: withResolvedTrial moves --trial-nvda into the resolved trial, and submit refuses one with no trial", async () => {
  const resolved = JSON.parse(await withResolvedTrial(JSON.stringify({ ...SUBMIT, trialSpec: "nvda-worker@0.19.0", trialNvda: "2026.3.2" }), async () => TRIAL));
  assert.deepEqual(resolved.trial, NVDA_TRIAL);
  assert.equal(resolved.trialNvda, undefined);
  assert.equal(submitRefusal(resolved, { now: NOW, known: null }), null);
  await assert.rejects(withResolvedTrial(JSON.stringify({ trialSpec: "nvda-worker@0.19.0", trialNvda: "next" }), async () => TRIAL), /an NVDA release/);
  const alone = await withResolvedTrial(JSON.stringify({ ...SUBMIT, trialNvda: "2026.3.2" }), async () => { throw new Error("must not be asked"); });
  assert.match(submitRefusal(JSON.parse(alone), { now: NOW, known: null }) ?? "", /--trial-nvda is only for a --trial/);
});

test("A11-813: fleet capture submit sends --trial-nvda with its trial, and refuses it alone, malformed or beside --cases", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trial-nvda-cli-"));
  const sentFile = join(dir, "sent.json");
  const transport: Transport = () => ({ file: process.execPath, args: ["-e", `const sent = require("fs").readFileSync(0, "utf8"); if (sent) require("fs").writeFileSync(${JSON.stringify(sentFile)}, sent); process.stdout.write('{"id":"fj-x"}')`] });
  const run = async (args: string[]) => {
    const err: string[] = [];
    const code = await cliMain(["capture", "submit", "--label", "A11-813", "--boxes", "w2,w3", ...args],
      { ...realDeps(), askPage: async () => null, transport, out: () => {}, err: (text: string) => { err.push(text); }, readFile: () => "https://x.test/a", submitter: () => "t@h" });
    return { code, err: err.join("") };
  };
  const pages = ["--pages", "https://x.test/a"];
  try {
    const ok = await run([...pages, "--trial", "nvda-worker@0.19.0", "--trial-nvda", "2026.3.2"]);
    assert.equal(ok.code, 0, ok.err);
    assert.equal(JSON.parse(readFileSync(sentFile, "utf8")).trialNvda, "2026.3.2");
    assert.match((await run([...pages, "--trial-nvda", "2026.3.2"])).err, /--trial-nvda is only for a --trial/);
    assert.match((await run([...pages, "--trial", "nvda-worker@0.19.0", "--trial-nvda", "next"])).err, /an NVDA release/);
    assert.match((await run(["--cases", "cases.json", "--trial-nvda", "2026.3.2"])).err, /--cases cannot be used with --trial-nvda/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A11-813: fleet job status says the NVDA a trial named", () => {
  const request = { version: 1 as const, id: "fj-20261217T120000Z-aaaaaa", ...SUBMIT, submittedAt: "2026-12-17T12:00:00.000Z", trial: NVDA_TRIAL };
  assert.ok(renderView(viewJob({ request, state: null, cancelled: false, beat: null, now: NOW })).includes("trial: @a11ign/screenreader-worker@0.19.0 (worker code trialcode0019) with NVDA 2026.3.2"));
});
