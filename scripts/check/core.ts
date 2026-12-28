/**
 * THE CORE THE PACKAGE IS CHECKED IN (a11ign/a11ign#2704, A11-1067).
 *
 * THIS REPOSITORY IS NOT SELF-CONTAINED. `control` has no dependency of any kind (ADR 0012), so it reaches the code beside it by relative path: the
 * fleet's `packages/worker-fleet`, the lab's `packages/lab`, and the core's `scripts/` and `guards`. So the package is LAID OVER a checkout of
 * a11ign/a11ign at the commit pinned in `ci.yml`'s `CORE_REF`, and the core's own eslint, tsc and rstest config run over it: the one toolchain, not a copy of it.
 *
 * THE PACKAGE IS THIS REPOSITORY'S ROOT (a11ign/a11ign#4217), AND THE CORE STILL KNOWS IT AS `packages/control`. Every `packages/control/...` the code and
 * the tests name is that laid path, in the core's checkout and on the control plane, and it does not move when this repository's layout does.
 * `packages/worker-fleet` is the layer `deploy-pins.json` names; laying screenreader-fleet's own manifest into the core's workspace does not work
 * (it pins `@a11ign/judge` and `@a11ign/evidence` at 0.1.0, so `pnpm install --frozen-lockfile` refuses), which is why layers are laid after the install.
 *
 * The core and its install are KEPT between runs, one folder for each checkout: workers run side by side, and a shared core would hold whichever
 * package was laid last. It is outside the checkout, where `layout-check` would not meet a second workspace and eslint would not ignore it.
 */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Exec, mustExec } from "./exec.ts";

export const CORE_REMOTE = "https://github.com/a11ign/a11ign.git";

/**
 * The root's files that make up the package in the core. `deploy-pins.json` is control's declaration (a11ign/a11ign#5085); `pnpm-lock.yaml` is what
 * `control-has-no-dependencies.test.ts` reads the layers' closure from (a11ign/a11ign#5312); `grafana/` is the dashboard a test reads (A11-1061).
 * `package.json` is laid too, cut down (`laidManifest`).
 */
export const LAID = ["src", "ansible", "layers.json", "deploy-pins.json", "pnpm-lock.yaml", "CLAUDE.md", "README.md", "grafana"];

export const LAID_AT = "packages/control";

/** `name` and `exports` are what the core's workspace resolves by and `dependencies` what the dependency-free test reads; the rest is this repository's own tooling. */
const NOT_LAID_FROM_MANIFEST = ["version", "scripts", "devDependencies", "packageManager", "engines"];

export function laidManifest(manifest: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(manifest).filter(([key]) => !NOT_LAID_FROM_MANIFEST.includes(key)));
}

export function coreRef(checkout: string): string {
  const pin = /^ {2}CORE_REF: ([0-9a-f]{40})$/m.exec(readFileSync(join(checkout, ".github/workflows/ci.yml"), "utf8"));
  if (!pin) throw new Error("no `CORE_REF: <full commit sha>` line in .github/workflows/ci.yml");
  return pin[1];
}

export function keptRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "a11ign", "control-check");
}

export function keptFolder(cacheRoot: string, checkout: string): string {
  return join(cacheRoot, createHash("sha256").update(realpathSync(checkout)).digest("hex").slice(0, 16));
}

function read(file: string): string | undefined {
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function lockHolder(folder: string): number | undefined {
  const pid = Number(read(join(folder, "lock")));
  return pid > 0 && isAlive(pid) ? pid : undefined;
}

/** One run at a time in a checkout: two would lay over each other's package. A lock whose process has gone is taken over. */
function lock(folder: string): () => void {
  const file = join(folder, "lock");
  // `wx` first, so two runs that start together cannot both take a free lock.
  const take = (): void => writeFileSync(file, String(process.pid), { flag: "wx" });
  try {
    take();
  } catch {
    const holder = lockHolder(folder);
    if (holder) throw new Error(`another check of this checkout is running (process ${holder}); wait for it, or stop it`);
    rmSync(file, { force: true });
    take();
  }
  return () => rmSync(file, { force: true });
}

/** Removes the folders whose checkout is gone: a worker's worktree is deleted with its ticket, and its core is some hundred megabytes. */
export function pruneKept(cacheRoot: string): void {
  for (const name of readdirSync(cacheRoot)) {
    const folder = join(cacheRoot, name);
    const checkout = read(join(folder, "checkout"));
    if (checkout && !existsSync(checkout) && !lockHolder(folder)) rmSync(folder, { recursive: true, force: true });
  }
}

export interface PrepareOptions {
  checkout: string;
  cacheRoot: string;
  remote: string;
  run: Exec;
}

export interface Core {
  dir: string;
  release: () => void;
}

/** The marker is written only after the work succeeded, so an interrupted fetch or install is redone. */
function redoUnlessStamped(marker: string, stamp: string, dir: string, work: () => void): void {
  if (read(marker) === stamp && existsSync(dir)) return;
  rmSync(marker, { force: true });
  rmSync(dir, { recursive: true, force: true });
  work();
  writeFileSync(marker, stamp);
}

function install({ checkout, remote, run }: PrepareOptions, folder: string): void {
  const ref = coreRef(checkout);
  const core = join(folder, "core");
  redoUnlessStamped(join(folder, "installed"), ref, core, () => {
    mkdirSync(core, { recursive: true });
    for (const command of [
      ["git", "init", "--quiet"], ["git", "remote", "add", "origin", remote], ["git", "fetch", "--quiet", "--depth", "1", "origin", ref],
      ["git", "checkout", "--quiet", "FETCH_HEAD"], ["pnpm", "install", "--frozen-lockfile"],
    ]) mustExec(run, command, core);
  });
}

/** What CI checks out: tracked files and new ones, from the working tree, and nothing `.gitignore` names. */
function copyPackage({ checkout, run }: PrepareOptions, target: string): void {
  const gone = LAID.filter((entry) => !existsSync(join(checkout, entry)));
  if (gone.length > 0) throw new Error(`the laid file list names what this checkout does not hold: ${gone.join(", ")}`);
  const listed = mustExec(run, ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...LAID], checkout);
  for (const file of listed.split("\0").filter(Boolean)) {
    if (!existsSync(join(checkout, file))) continue;
    mkdirSync(dirname(join(target, file)), { recursive: true });
    cpSync(join(checkout, file), join(target, file), { verbatimSymlinks: true });
  }
}

/** The core's eslint config plus the one rule of this repository's: `node:test` there is a shim (`node-test-rule.ts`). */
function eslintConfig(): string {
  const rule = pathToFileURL(fileURLToPath(new URL("./node-test-rule.ts", import.meta.url))).href;
  return `import core from "./eslint.config.js";\nimport { withNodeTestRule } from ${JSON.stringify(rule)};\n\nexport default await withNodeTestRule(core, import.meta.url);\n`;
}

function layPackage(options: PrepareOptions, core: string): void {
  const target = join(core, LAID_AT);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  copyPackage(options, target);
  const manifest = JSON.parse(readFileSync(join(options.checkout, "package.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(target, "package.json"), `${JSON.stringify(laidManifest(manifest), null, 2)}\n`);
  // Written rather than tracked: this repository holds ONE tsconfig, and this one means nothing outside the lay.
  writeFileSync(join(core, "tsconfig.control.json"), `{ "extends": "./tsconfig.json", "include": ["${LAID_AT}/src/**/*.ts"], "exclude": ["packages/guards/src/fixtures"] }\n`);
  writeFileSync(join(core, "eslint.control.config.js"), eslintConfig());
  // The core's tests list files with `git ls-files` (`walkTree`), and the core at `CORE_REF` still TRACKS `packages/control`, so a file this repository
  // renames would be listed under its old name (a11ign/a11ign#4268). `-f` because a core that lays this package gitignores it (a11ign/a11ign#3506).
  mustExec(options.run, ["git", "add", "-Af", LAID_AT], core);
}

interface LayerPins {
  layers: Record<string, { remote: string; version: string; path: string }>;
  lab: { remote: string; tag: string; path: string };
}

const LAYER_STAMP = "layer-";

/** A layer the pins no longer name at its path: CI's fresh core has none there, so the kept one must not either. */
function dropLayers(folder: string, wanted: readonly string[]): void {
  for (const name of readdirSync(folder).filter((entry) => entry.startsWith(LAYER_STAMP))) {
    const path = decodeURIComponent(name.slice(LAYER_STAMP.length));
    if (wanted.includes(path)) continue;
    rmSync(join(folder, "core", path), { recursive: true, force: true });
    rmSync(join(folder, name));
  }
}

/**
 * THE LAYERS THE TESTS READ ARE LAID FROM THIS REPOSITORY'S OWN PINS (a11ign/a11ign#5312): the core at `CORE_REF` lays none, and tests read their sources
 * by path. `deploy-pins.json` declares the release of each that control deploys, so no second list can drift from it.
 */
function layLayers({ checkout, run }: PrepareOptions, folder: string): void {
  const core = join(folder, "core");
  const pins = JSON.parse(readFileSync(join(checkout, "deploy-pins.json"), "utf8")) as LayerPins;
  const layers = [...Object.values(pins.layers).map((layer) => ({ ...layer, tag: `v${layer.version}` })), pins.lab];
  dropLayers(folder, layers.map((layer) => layer.path));
  for (const { remote, tag, path } of layers) {
    const target = resolve(core, path);
    if (!target.startsWith(`${resolve(core)}${sep}`)) throw new Error(`deploy-pins.json lays a layer outside the core: "${path}"`);
    redoUnlessStamped(join(folder, `${LAYER_STAMP}${encodeURIComponent(path)}`), `${remote} ${tag}`, target, () => {
      mustExec(run, ["git", "clone", "--quiet", "--depth", "1", "--branch", tag, remote, path], core);
    });
  }
}

function step(name: string, work: () => void): void {
  try {
    work();
  } catch (error) {
    throw new Error(`preparing the core failed at "${name}": ${(error as Error).message}`);
  }
}

export function prepareCore(options: PrepareOptions): Core {
  const folder = keptFolder(options.cacheRoot, options.checkout);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "checkout"), realpathSync(options.checkout));
  pruneKept(options.cacheRoot);
  const release = lock(folder);
  const dir = join(folder, "core");
  try {
    step("fetch and install the core", () => install(options, folder));
    step("lay the package", () => layPackage(options, dir));
    step("lay the layers", () => layLayers(options, folder));
  } catch (error) {
    release();
    throw error;
  }
  return { dir, release };
}
