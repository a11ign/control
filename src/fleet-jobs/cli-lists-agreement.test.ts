/**
 * A11-734, built under A11-732: `fleet job agreement` is on the CLI workers run, and the CLI's own usage text lists it. The installed wrapper
 * (`~/.local/bin/fleet`) runs `~/.agent-org/fleet-cli/src/fleet-jobs/cli.ts`; the usage line a worker reads first (no arguments) used to leave out `diff` and `agreement`.
 * The CLI is run as a child process, the way the wrapper runs it, so what is read is what a worker sees.
 */
import { test } from "node:test";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const REPO_CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const INSTALLED_CLI = join(homedir(), ".agent-org/fleet-cli/src/fleet-jobs/cli.ts");
/** The usage code `EXIT.USAGE` names in cli.ts. */
const USAGE = 2;

function run(cli: string, args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, HOME: process.env.HOME ?? homedir() } });
  return { status: result.status, out: result.stdout ?? "", err: result.stderr ?? "" };
}

const JOB = "fj-20260101T000000Z-aaaaaa";

/** What every copy of the CLI that has `agreement` says: `fleet job` usage lists it, and it needs --dir. */
function jobUsageListsAgreement(cli: string): void {
  const job = run(cli, ["job", "nonsense", JOB]);
  assert.equal(job.status, USAGE);
  assert.match(job.err, /usage: fleet job status\|diff\|wait\|cancel\|recapture\|list\|fetch\|agreement/);
  const noDir = run(cli, ["job", "agreement"]);
  assert.equal(noDir.status, USAGE);
  assert.match(noDir.err, /fleet job agreement needs --dir/);
}

/** The usage line a worker reads first, with no arguments: it leaves out nothing `fleet job` has. Fixed in this repository by A11-734. */
function bareUsageListsAgreement(cli: string): void {
  const bare = run(cli, []);
  assert.equal(bare.status, USAGE);
  assert.match(bare.err, /^usage: fleet capture submit/);
  assert.match(bare.err, /fleet job status\|diff\|wait\|cancel\|recapture\|list\|fetch\|agreement/);
}

test("the repository's CLI lists `fleet job agreement` in its bare usage and in `fleet job` usage, and agreement needs --dir", () => { bareUsageListsAgreement(REPO_CLI); jobUsageListsAgreement(REPO_CLI); });

test("the installed CLI lists `fleet job agreement` in `fleet job` usage and runs it (its bare usage line is fixed by this change, and reaches the installed copy at its next install)", { skip: existsSync(INSTALLED_CLI) ? false : `no installed copy at ${INSTALLED_CLI} (CI and other hosts have none)` }, () => jobUsageListsAgreement(INSTALLED_CLI));
