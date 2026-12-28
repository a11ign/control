/**
 * `pnpm run check`: what CI checks, on this machine (A11-1067).
 *
 *   pnpm run check                  everything, the changed test files first
 *   pnpm run check --changed        types, lint, layout and the root's tests, then the package tests the change reaches
 *   pnpm run check --part=quick     one part, as CI's `checks` job runs it
 *   pnpm run check --part=suite     the package's tests in one run
 *   pnpm run check --part=suite --shard=<i>/<n>   share <i> of <n> of their files, as each of CI's `suite` jobs runs one
 */
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CORE_REMOTE, keptRoot, prepareCore } from "./core.ts";
import { exec } from "./exec.ts";
import { planSteps, type Request } from "./plan.ts";
import { exitCode, runSteps, summary } from "./run.ts";
import { parseShard } from "./shard.ts";
import { SLOW_TESTS } from "./slow-tests.ts";
import { PARTS, type Part } from "./stages.ts";

const USAGE = `usage: pnpm run check [--changed | --part=${PARTS.join("|")} [--shard=<i>/<n> with --part=suite]]`;

export function parseArgs(args: readonly string[]): Request {
  const request: Request = { changed: false };
  for (const arg of args) {
    const part = PARTS.find((name: Part) => arg === `--part=${name}`);
    if (arg === "--changed") request.changed = true;
    else if (part) request.part = part;
    else if (arg.startsWith("--shard=")) request.shard = parseShard(arg.slice("--shard=".length));
    // pnpm passes a bare `--` through to the script.
    else if (arg !== "--") throw new Error(`unknown argument "${arg}"\n${USAGE}`);
  }
  if (request.changed && request.part) throw new Error(`--changed and --part do not go together\n${USAGE}`);
  if (request.shard && request.part !== "suite") throw new Error(`--shard goes with --part=suite only\n${USAGE}`);
  return request;
}

function main(args: readonly string[]): number {
  const request = parseArgs(args);
  const checkout = fileURLToPath(new URL("../../", import.meta.url));
  const core = prepareCore({ checkout, cacheRoot: keptRoot(), remote: CORE_REMOTE, run: exec });
  try {
    const steps = planSteps(request, { checkout, core: core.dir, run: exec, slow: SLOW_TESTS, env: process.env });
    const results = runSteps(steps, (line) => process.stdout.write(`${line}\n`));
    process.stdout.write(`\n${summary(results).join("\n")}\n`);
    return exitCode(results);
  } finally {
    core.release();
  }
}

// `realpathSync`: reached through a symlink, `argv[1]` is the link and `import.meta.url` the file, and the check would do nothing and exit 0.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}
