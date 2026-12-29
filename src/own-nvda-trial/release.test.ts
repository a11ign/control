/** A11-1134: the trial release's own checker, asked on this machine about the add-on's lines of a build's file list. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedOf, layRelease, OLDER_BUILD } from "../fake-own-nvda-release.ts";
import { addOnLines, askChecker } from "./release.ts";

const PACKAGE = "node_modules/@a11ign/screenreader-worker";

test("the checker is asked with --list and the add-on's lines; a release without one answers nothing; one that cannot answer throws", () => {
  const repo = mkdtempSync(join(tmpdir(), "own-nvda-release-"));
  try {
    const lines = addOnLines("aa  userConfig/addons/nvdaSpeechStream/a.py\r\nbb  library.zip\r\ncc  userConfig/addons/nvdaSpeechStream/b.py\r\n");
    assert.deepEqual(lines, ["aa  userConfig/addons/nvdaSpeechStream/a.py", "cc  userConfig/addons/nvdaSpeechStream/b.py"]);
    layRelease(repo, OLDER_BUILD);
    assert.deepEqual(askChecker(join(repo, PACKAGE), lines), OLDER_BUILD);
    assert.deepEqual(askedOf(repo), [{ args: ["--list"], stdin: lines.join("\n") }]);
    layRelease(repo, { cannot: "the list is unreadable" });
    assert.throws(() => askChecker(join(repo, PACKAGE), lines), /gave no answer \(exit 1\): .*the list is unreadable/s);
    layRelease(repo, null);
    assert.equal(askChecker(join(repo, PACKAGE), lines), null);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
