/**
 * THE CHECKS, IN ORDER, AND THE ONLY PLACE A CHECK COMMAND IS WRITTEN (A11-1067). `pnpm run check` runs this list, and `ci.yml` runs `pnpm run check`
 * with a part's name and no command of its own, so CI cannot run a check a worker's machine does not (`ci.test.ts` holds that).
 *
 * `core` is the kept checkout of a11ign/a11ign that the package is laid into (`core.ts`); `checkout` is this repository's root.
 */

export const PARTS = ["quick", "suite"] as const;
export type Part = (typeof PARTS)[number];

export interface Stage {
  name: string;
  part: Part;
  cwd: "core" | "checkout";
  command: readonly string[];
}

/** Where the package's tests are in the core. An `--include` of this REPLACES the core config's own glob. */
export const PACKAGE_TESTS = "packages/control/**/*.test.ts";

/** The package's tests on the core's own rstest config. The files to run are added by the caller, as `--include` flags. */
const CONFIG = ["--config", "scripts/rstest/rstest.config.ts"];
export const PACKAGE_TEST_COMMAND = ["pnpm", "exec", "rstest", "run", ...CONFIG];
/** The same config, asked which files a run would take. */
export const PACKAGE_TEST_LIST = ["pnpm", "exec", "rstest", "list", "--filesOnly", ...CONFIG];

export const STAGES: readonly Stage[] = [
  // `--no-ignore`: a core that lays this package lints it nowhere (`packages/control/**` is in its `ignores`, a11ign/a11ign#3506), because the package
  // is linted HERE; without the flag eslint exits 2 on "all files ignored". The config is the core's own plus `node-test-rule.ts` (`core.ts` writes it).
  { name: "lint", part: "quick", cwd: "core", command: ["pnpm", "exec", "eslint", "--no-ignore", "--config", "eslint.control.config.js", "packages/control"] },
  { name: "types", part: "quick", cwd: "core", command: ["pnpm", "exec", "tsc", "--noEmit", "-p", "tsconfig.control.json"] },
  // ADR 0043, Decision 7 (a11ign/a11ign#4217): the package is at the root, with one README, one manifest and no workspace file.
  { name: "layout", part: "quick", cwd: "checkout", command: ["pnpm", "run", "layout-check"] },
  { name: "root types", part: "quick", cwd: "checkout", command: ["pnpm", "run", "typecheck"] },
  { name: "root tests", part: "quick", cwd: "checkout", command: ["pnpm", "test"] },
  { name: "package tests", part: "suite", cwd: "core", command: [...PACKAGE_TEST_COMMAND, "--include", PACKAGE_TESTS] },
];
