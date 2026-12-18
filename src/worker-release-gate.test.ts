import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gateRefusal } from "./worker-release-gate.ts";
import type { AgreementReport, Grandfathered } from "./worker-release-gate.ts";

const grandfathered = JSON.parse(readFileSync(new URL("./worker-agreement/grandfathered.json", import.meta.url), "utf8")) as Grandfathered;
const good = (): AgreementReport => ({ workerVersion: "0.16.0", job: "fj-1", status: { state: "done", selfAgreement: { pagesCompared: 61, overall: { rate: 0.996 }, channels: { focusOrder: { rate: 0.985 } }, incomplete: { share: 0 } } } });
const refusal = (report: AgreementReport | null) => gateRefusal({ version: "0.16.0", report, grandfathered });

test("the pin in deploy-pins.json passes the gate: grandfathered or reported", () => {
  const pins = JSON.parse(readFileSync(new URL("../deploy-pins.json", import.meta.url), "utf8"));
  const version: string = pins.layers["nvda-worker"].version;
  const path = new URL(`./worker-agreement/${version}.json`, import.meta.url);
  const report = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as AgreementReport : null;
  assert.equal(gateRefusal({ version, report, grandfathered }), null);
});

test("a complete report passes", () => assert.equal(refusal(good()), null));
test("a pin with no report is refused", () => assert.match(refusal(null)!, /no self-agreement report/));
test("a report for another version is refused", () => assert.match(refusal({ ...good(), workerVersion: "0.15.1" })!, /not the pinned 0\.16\.0/));
test("a job that is not done is refused", () => assert.match(refusal({ ...good(), status: { ...good().status, state: "running" } })!, /not done/));
test("fewer than 61 pages is refused", () => {
  const r = good(); r.status!.selfAgreement!.pagesCompared = 60;
  assert.match(refusal(r)!, /60 pages compared, at least 61/);
});
test("overall below 99.5% is refused", () => {
  const r = good(); r.status!.selfAgreement!.overall!.rate = 0.994;
  assert.match(refusal(r)!, /overall self-agreement 99\.40%/);
});
test("focusOrder below 98% is refused", () => {
  const r = good(); r.status!.selfAgreement!.channels!.focusOrder!.rate = 0.979;
  assert.match(refusal(r)!, /focusOrder self-agreement 97\.90%/);
});
test("an incomplete share of exactly 2% passes, and over it is refused", () => {
  const at = good(); at.status!.selfAgreement!.incomplete!.share = 0.02;
  assert.equal(refusal(at), null);
  const over = good(); over.status!.selfAgreement!.incomplete!.share = 0.0201;
  assert.match(refusal(over)!, /incomplete share 2\.01% of units is over 2\.00%/);
});
test("a report with no incomplete share is refused as unreadable", () => {
  const r = good(); delete r.status!.selfAgreement!.incomplete;
  assert.match(refusal(r)!, /incomplete share unreadable/);
});
test("a null incomplete share (no units) is read as 0", () => {
  const r = good(); r.status!.selfAgreement!.incomplete!.share = null;
  assert.equal(refusal(r), null);
});
test("a job with no self-agreement is refused, naming pages", () => assert.match(refusal({ ...good(), status: { state: "done", selfAgreement: null } })!, /0 pages compared/));
test("the first failing condition is the one named", () => {
  const r = good(); r.status!.state = "failed"; r.status!.selfAgreement!.pagesCompared = 3;
  assert.match(refusal(r)!, /not done/);
});
test("a grandfathered version needs no report", () => assert.equal(gateRefusal({ version: "0.9.0", report: null, grandfathered: { "0.9.0": "A11-668" } }), null));
