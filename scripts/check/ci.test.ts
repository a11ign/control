/**
 * CI AND `pnpm run check` CANNOT DIFFER (A11-1067). The `checks` and `suite` jobs run control's install and a part of the check, and no command of their
 * own; together they name every part once. A job this file does not name fails too, so a new check cannot arrive beside the script unseen.
 * `suite` may be a matrix of shards (A11-1085), in one shape only: together its jobs run every file once.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { PARTS, STAGES } from "./stages.ts";

const CHECK_JOBS = ["checks", "suite"];

/** The jobs that are outside the script, and why. */
const OUTSIDE: Record<string, string> = {
  changeset: "reads the pull request's body from GitHub, in the shared workflow",
  ansible: "needs ansible-core, Python and PowerShell",
  "release-dry-run": "runs the release's own path on a scratch clone",
  "workflow-check": "reads job times from GitHub with the run's token, which no job that runs the package's tests is given",
  gate: "only reads the other jobs' results",
};

/** An `end-<job>` is outside the script too, and only in the one shape that runs nothing: the step that cancels the run (HEY-680). */
const END_RUN_STEP = /^hey-proxie\/toolchain\/actions\/end-run@[0-9a-f]{40}$/;
const isEnder = (name: string, { steps = [] }: Job): boolean => name.startsWith("end-") && steps.length === 1 && END_RUN_STEP.test(steps[0].uses ?? "");

const SETUP_ACTIONS = /^(actions\/checkout|pnpm\/action-setup|actions\/setup-node)@/;
const INSTALL = "pnpm install --frozen-lockfile";
const CHECK = /^pnpm run check --part=(\S+)$/;
/** The one way a part is shared out: every job of the matrix takes its own number of as many as there are. */
const SHARD = " --shard=${{ matrix.shard }}/${{ strategy.job-total }}";

interface Step { run?: string; uses?: string; with?: Record<string, unknown>; [key: string]: unknown }
interface Job { steps?: Step[]; [key: string]: unknown }

const JOB_KEYS = ["runs-on", "timeout-minutes", "steps"];
/** The one condition a part of the check may carry: the heavy one stays off a draft, and `gate` reads a skipped job as red. */
const NOT_ON_A_DRAFT = "github.event_name != 'pull_request' || !github.event.pull_request.draft";
/** Shards numbered 1 to n with no gap, none cancelled by another's failure, and nothing else in the matrix. */
function isShardMatrix(value: unknown): boolean {
  const count = (value as { matrix?: { shard?: unknown[] } } | null)?.matrix?.shard?.length ?? 0;
  return count > 0 && isDeepStrictEqual(value, { "fail-fast": false, matrix: { shard: Array.from({ length: count }, (_, index) => index + 1) } });
}

const allowed = (job: string, key: string, value: unknown): boolean =>
  JOB_KEYS.includes(key) || (job === "suite" && ((key === "if" && value === NOT_ON_A_DRAFT) || (key === "strategy" && isShardMatrix(value))));
const STEP_KEYS = ["name", "uses", "with", "run"];

function stepViolations(job: string, step: Step, parts: string[], sharded: boolean): string[] {
  const extra = Object.keys(step).filter((key) => !STEP_KEYS.includes(key)).map((key) => `${job}: a step sets \`${key}\``);
  if (step.uses !== undefined) {
    const foreign = !SETUP_ACTIONS.test(step.uses) || step.with?.repository !== undefined;
    return foreign ? [...extra, `${job}: a step uses ${step.uses}`] : extra;
  }
  const run = step.run ?? "";
  // A matrix without the flag would run the whole part in every job, and the flag without a matrix names no number.
  const flagged = run.endsWith(SHARD);
  const part = flagged === sharded ? CHECK.exec(flagged ? run.slice(0, -SHARD.length) : run)?.[1] : undefined;
  if (part !== undefined) parts.push(part);
  else if (step.run !== INSTALL) return [...extra, `${job}: runs \`${step.run}\`, which the check does not`];
  return extra;
}

function violations(workflow: string): string[] {
  const jobs = (parse(workflow) as { jobs: Record<string, Job> }).jobs;
  const parts: string[] = [];
  const found = Object.entries(jobs).flatMap(([name, job]) => {
    if (!CHECK_JOBS.includes(name)) return name in OUTSIDE || isEnder(name, job) ? [] : [`${name}: a job that is neither a part of the check nor named as outside it`];
    const keys = Object.keys(job).filter((key) => !allowed(name, key, job[key])).map((key) => `${name}: the job sets \`${key}\``);
    return [...keys, ...(job.steps ?? []).flatMap((step) => stepViolations(name, step, parts, "strategy" in job))];
  });
  const named = [...parts].sort().join(", ");
  const wanted = [...PARTS].sort().join(", ");
  return named === wanted ? found : [...found, `the jobs name the parts [${named}], and the check has [${wanted}]`];
}

const ci = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");

const altered = (from: string, to: string): string => {
  assert.ok(ci.includes(from), `positive control: ci.yml holds ${from}`);
  return ci.replace(from, to);
};

test("ci.yml runs nothing the check does not, and every part of the check once", () => {
  assert.deepEqual(violations(ci), []);
});

test("an extra command in a check job fails", () => {
  const extra = altered("      - run: pnpm run check --part=quick\n", "      - run: pnpm run check --part=quick\n      - run: pnpm run lint:extra\n");
  assert.deepEqual(violations(extra), ["checks: runs `pnpm run lint:extra`, which the check does not"]);
});

const SUITE_STEP = "      - run: pnpm run check --part=suite --shard=${{ matrix.shard }}/${{ strategy.job-total }}\n";

/** The matrix's list as `ci.yml` writes it: the one place the count is, so this test holds for any. */
const SHARD_LIST = /shard: \[[\d, ]+\]/.exec(ci)?.[0] ?? "no shard list";

test("the shards are 1 to n, each run once and none cancelled, and only the suite has them", () => {
  const strategy = /suite: the job sets `strategy`/;
  assert.match(violations(altered(SHARD_LIST, "shard: [1, 3]"))[0], strategy);
  assert.match(violations(altered(SHARD_LIST, "shard: []"))[0], strategy);
  assert.match(violations(altered("      fail-fast: false\n", ""))[0], strategy);
  assert.match(violations(altered(`${SHARD_LIST}\n`, `${SHARD_LIST}\n        node: [22, 24]\n`))[0], strategy);
  assert.match(violations(altered("  checks:\n", "  checks:\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1]\n"))[0], /checks: the job sets `strategy`/);
  assert.match(violations(altered("${{ strategy.job-total }}", "3"))[0], /suite: runs `.*--shard=.*\/3`, which the check does not/);
  assert.match(violations(altered(SHARD, ""))[0], /suite: runs `pnpm run check --part=suite`, which the check does not/);
  assert.match(violations(altered("--part=quick\n", `--part=quick${SHARD}\n`))[0], /checks: runs `.*`, which the check does not/);
});

test("a part no job runs, and a part run twice, fail", () => {
  assert.match(violations(altered(SUITE_STEP, ""))[0], /name the parts \[quick\]/);
  assert.match(violations(altered("--part=suite", "--part=quick"))[0], /name the parts \[quick, quick\]/);
});

test("a job the test does not name fails", () => {
  assert.deepEqual(violations(altered("  gate:\n", "  extra:\n    runs-on: ubuntu-latest\n    steps: []\n  gate:\n")), ["extra: a job that is neither a part of the check nor named as outside it"]);
});

test("a job named as an ender that does more than cancel the run fails", () => {
  const busy = altered("        with: { failed-job: checks }\n", "        with: { failed-job: checks }\n      - run: pnpm install\n");
  assert.match(violations(busy)[0], /^end-checks: a job that is neither/);
});

test("a check job cannot hide a command in an action, a condition or a setting of its own", () => {
  const install = "      - run: pnpm install --frozen-lockfile\n      - run: pnpm run check --part=quick\n";
  assert.match(violations(altered(install, `      - uses: some/lint-action@v1\n${install}`))[0], /uses some\/lint-action@v1/);
  assert.match(violations(altered("--part=quick\n", "--part=quick\n        continue-on-error: true\n"))[0], /sets `continue-on-error`/);
  assert.match(violations(altered("!github.event.pull_request.draft\n", "false\n"))[0], /suite: the job sets `if`/);
  assert.match(violations(altered("  checks:\n", "  checks:\n    if: github.event_name != 'pull_request' || !github.event.pull_request.draft\n"))[0], /checks: the job sets `if`/);
});

test("the stages are the checks CI ran before the script, in this order", () => {
  assert.deepEqual(STAGES.map((stage) => `${stage.part} ${stage.cwd}: ${stage.command.join(" ")}`), [
    "quick core: pnpm exec eslint --no-ignore --config eslint.control.config.js packages/control",
    "quick core: pnpm exec tsc --noEmit -p tsconfig.control.json",
    "quick checkout: pnpm run layout-check",
    "quick checkout: pnpm run typecheck",
    "quick checkout: pnpm test",
    "suite core: pnpm exec rstest run --config scripts/rstest/rstest.config.ts --include packages/control/**/*.test.ts",
  ]);
  const { scripts } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> };
  assert.equal(scripts["layout-check"], "layout-check");
  assert.equal(scripts.typecheck, "tsc --noEmit");
  assert.equal(scripts.check, "node scripts/check/cli.ts");
});
