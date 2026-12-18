import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgreementUsageError, agreementOfFetch } from "./agreement-of-fetch.ts";
import { main, realDeps } from "./cli.ts";
import { observedIncomplete, record } from "./self-agreement.fixture.ts";

const PAGES = ["http://x/a", "http://x/b", "http://x/c"];

/** a: links cut at the deadline in pass 2. b: differs only by U+FFFC. c: really differs. */
function fetched(): string {
  const dir = mkdtempSync(join(tmpdir(), "agreement-"));
  const files: Record<string, unknown> = {
    "a.p1.json": record({ links: ["1", "2", "3", "4"], headings: ["h"] }),
    "a.p2.json": record({ links: ["1"], headings: ["h"] }, observedIncomplete("links")),
    "b.p1.json": record({ formFields: ["Search, edit, \uFFFC"] }),
    "b.p2.json": record({ formFields: ["Search, edit"] }),
    "c.p1.json": record({ headings: ["x", "y"] }),
    "c.p2.json": record({ headings: ["x", "z"] }),
  };
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(body));
  const captures = PAGES.flatMap((page, i) => [1, 2].map((pass) => ({ page, pass, file: `${"abc"[i]}.p${pass}.json`, status: "done" })));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ pages: PAGES, passes: 2, captures }));
  return dir;
}

test("a fetched job gives the figure: incomplete channels compared over the rows both reached, U+FFFC normalised", () => {
  const dir = fetched();
  try {
    const r = agreementOfFetch({ dir });
    assert.deepEqual([r.overall.agreed, r.overall.units], [4, 5]);
    assert.deepEqual(r.incomplete.pages, [{ page: PAGES[0], channels: ["links"], units: 3 }]);
    assert.equal(r.incomplete.share, 3 / 8);
  } finally { rmSync(dir, { recursive: true }); }
});

test("--without-page drops the page before computing, and an unknown page is a usage error", () => {
  const dir = fetched();
  try {
    const r = agreementOfFetch({ dir, withoutPages: [PAGES[2]!] });
    assert.deepEqual([r.overall.agreed, r.overall.units, r.pagesCompared], [3, 3, 2]);
    assert.throws(() => agreementOfFetch({ dir, withoutPages: ["http://x/none"] }), AgreementUsageError);
  } finally { rmSync(dir, { recursive: true }); }
});

test("fleet job agreement prints the status lines, or exits 2 for a directory with no manifest", async () => {
  const dir = fetched();
  const empty = mkdtempSync(join(tmpdir(), "agreement-empty-"));
  mkdirSync(join(empty, "sub"));
  try {
    const out: string[] = []; const err: string[] = [];
    const deps = { ...realDeps(), out: (s: string) => { out.push(s); }, err: (s: string) => { err.push(s); } };
    assert.equal(await main(["job", "agreement", "--dir", dir], deps), 0);
    assert.match(out.join(""), /incomplete \(rows not reached\): 37\.50% of units \(3 units, 1 channels on 1 pages\)/);
    assert.match(out.join(""), /links: 100\.0% \(1\/1\), 3 incomplete on 1 pages/);
    assert.equal(await main(["job", "agreement", "--dir", empty], deps), 2);
    assert.match(err.join(""), /manifest\.json cannot be read/);
    assert.equal(await main(["job", "agreement"], deps), 2);
  } finally { rmSync(dir, { recursive: true }); rmSync(empty, { recursive: true }); }
});
