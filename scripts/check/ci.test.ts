/**
 * CI AND `pnpm run check` CANNOT DIFFER (A11-1067). The `checks` and `suite` jobs run control's install and a part of the check, and no command of their
 * own; together they name every part once. A job this file does not name fails too, so a new check cannot arrive beside the script unseen.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { PARTS, STAGES } from "./stages.ts";

const CHECK_JOBS = ["checks", "suite"];

/** The jobs that are outside the script, and why. */
const OUTSIDE: Record<string, string> = {
  changeset: "reads the pull request's body from GitHub, in the shared workflow",
  ansible: "needs ansible-core, Python and PowerShell",
  "release-dry-run": "runs the release's own path on a scratch clone",
  gate: "only reads the other jobs' results",
};

const SETUP_ACTIONS = /^(actions\/checkout|pnpm\/action-setup|actions\/setup-node)@/;
const INSTALL = "pnpm install --frozen-lockfile";
const CHECK = /^pnpm run check --part=(\S+)$/;

interface Step { run?: string; uses?: string; with?: Record<string, unknown>; [key: string]: unknown }
interface Job { steps?: Step[]; [key: string]: unknown }

const JOB_KEYS = ["runs-on", "steps"];
/** The one condition a part of the check may carry: the heavy one stays off a draft, and `gate` reads a skipped job as red. */
const NOT_ON_A_DRAFT = "github.event_name != 'pull_request' || !github.event.pull_request.draft";
const allowed = (job: string, key: string, value: unknown): boolean => JOB_KEYS.includes(key) || (job === "suite" && key === "if" && value === NOT_ON_A_DRAFT);
const STEP_KEYS = ["name", "uses", "with", "run"];

function stepViolations(job: string, step: Step, parts: string[]): string[] {
  const extra = Object.keys(step).filter((key) => !STEP_KEYS.includes(key)).map((key) => `${job}: a step sets \`${key}\``);
  if (step.uses !== undefined) {
    const foreign = !SETUP_ACTIONS.test(step.uses) || step.with?.repository !== undefined;
    return foreign ? [...extra, `${job}: a step uses ${step.uses}`] : extra;
  }
  const part = CHECK.exec(step.run ?? "")?.[1];
  if (part !== undefined) parts.push(part);
  else if (step.run !== INSTALL) return [...extra, `${job}: runs \`${step.run}\`, which the check does not`];
  return extra;
}

function violations(workflow: string): string[] {
  const jobs = (parse(workflow) as { jobs: Record<string, Job> }).jobs;
  const parts: string[] = [];
  const found = Object.entries(jobs).flatMap(([name, job]) => {
    if (!CHECK_JOBS.includes(name)) return name in OUTSIDE ? [] : [`${name}: a job that is neither a part of the check nor named as outside it`];
    const keys = Object.keys(job).filter((key) => !allowed(name, key, job[key])).map((key) => `${name}: the job sets \`${key}\``);
    return [...keys, ...(job.steps ?? []).flatMap((step) => stepViolations(name, step, parts))];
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

test("a part no job runs, and a part run twice, fail", () => {
  assert.match(violations(altered("      - run: pnpm run check --part=suite\n", ""))[0], /name the parts \[quick\]/);
  assert.match(violations(altered("--part=suite", "--part=quick"))[0], /name the parts \[quick, quick\]/);
});

test("a job the test does not name fails", () => {
  assert.deepEqual(violations(altered("  gate:\n", "  extra:\n    runs-on: ubuntu-latest\n    steps: []\n  gate:\n")), ["extra: a job that is neither a part of the check nor named as outside it"]);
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
