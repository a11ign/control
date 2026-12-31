/**
 * THE CANDIDATE RELEASE OF A TRIAL, FETCHED AND READ (A11-673): the one place a trial's release is asked of npm, so `fleet:deploy --trial` and
 * `fleet capture submit --trial` say the same code for it.
 *
 * `npm view <package>@<version> dist.integrity` is the registry's own digest of the release, and `stagePublished` compares the tarball it packs with
 * that digest before anything is unpacked, as it does for a pin (`layer-pins.ts`). The code is what the release's own `dist/code-version.mjs`
 * answers, the same answer `installedReleaseCodeVersion` gives for a pin, so a box that serves the release reports exactly it on `/health`.
 */
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { makeStage, readDeployPins, stagePublished } from "../layer-pins.ts";
import type { DeployPins, Extract, Pack } from "../layer-pins.ts";
import { TRIAL_LAYER } from "./trial.ts";
import type { Trial } from "./trial.ts";

const VIEW_TIMEOUT_MS = 60_000;

/** The registry's integrity of a release, or the refusal when npm does not publish it. */
export type View = (spec: string) => { integrity: string } | { refusal: string };

/** `npm view <spec> dist.integrity`: a version npm does not publish prints nothing and exits non-zero. */
export const npmView: View = (spec) => {
  const run = spawnSync("npm", ["view", spec, "dist.integrity"], { encoding: "utf8", timeout: VIEW_TIMEOUT_MS });
  const integrity = (run.stdout ?? "").trim();
  if (run.status !== 0 || !/^sha512-[A-Za-z0-9+/]+=*$/.test(integrity)) {
    return { refusal: `npm does not publish ${spec} (npm view dist.integrity: ${(run.stderr ?? "").trim().split("\n").find((line) => /E404|ERR|not found/i.test(line)) ?? `exit ${run.status}`})` };
  }
  return { integrity };
};

export type ReleaseDeps = { view?: View; pack?: Pack; extract?: Extract; read?: (path: string) => Uint8Array; pins?: DeployPins; codeOf?: (dir: string) => Promise<string>;
  /** Read from the same unpacked release, before it is removed again (A11-1160: the fields it takes). */
  alsoRead?: (dir: string) => Promise<void> };

/** The code a release answers, from its own `dist/code-version.mjs` called with no directory (it returns the version its build stamped). */
export const releaseCode = async (dir: string): Promise<string> => String((await import(pathToFileURL(join(dir, "dist", "code-version.mjs")).href)).codeVersion());

/**
 * The manifest's pins with the worker layer's release swapped for the candidate, its integrity the registry's own: what a trial deploy stages and checks in
 * place of the pinned release. `deploy-pins.json` itself is never touched.
 */
export function candidatePins({ version, pins = readDeployPins(), view = npmView }: { version: string; pins?: DeployPins; view?: View }): { pins: DeployPins; package: string } | { refusal: string } {
  const declared = Object.hasOwn(pins.layers, TRIAL_LAYER) ? pins.layers[TRIAL_LAYER] : undefined;
  if (declared === undefined) return { refusal: `deploy-pins.json declares no ${TRIAL_LAYER} layer to try a release of` };
  const viewed = view(`${declared.package}@${version}`);
  if ("refusal" in viewed) return viewed;
  return { pins: { ...pins, layers: { ...pins.layers, [TRIAL_LAYER]: { ...declared, version, integrity: viewed.integrity } } }, package: declared.package };
}

/** The trial a staged candidate is: read from the release's own build stamp, never typed. */
export async function trialFromStaged({ version, pkg, dir, codeOf = releaseCode }: { version: string; pkg: string; dir: string; codeOf?: (dir: string) => Promise<string> }): Promise<Trial | { refusal: string }> {
  try { return { layer: TRIAL_LAYER, package: pkg, version, code: await codeOf(dir) }; } catch (error) {
    return { refusal: `${pkg}@${version} could not say its worker code: ${(error as Error).message}` };
  }
}

/** Resolve a trial release in a directory of its own, and remove that directory again: for a caller that wants only the `Trial`. */
export async function trialOfRelease(version: string, deps: ReleaseDeps = {}): Promise<Trial | { refusal: string }> {
  const candidate = candidatePins({ version, pins: deps.pins, view: deps.view });
  if ("refusal" in candidate) return candidate;
  const into = makeStage();
  try {
    const staged = stagePublished({ pins: { layers: { [TRIAL_LAYER]: candidate.pins.layers[TRIAL_LAYER]! } }, into, pack: deps.pack, extract: deps.extract, read: deps.read });
    if ("refusal" in staged) return staged;
    await deps.alsoRead?.(staged.dirs[TRIAL_LAYER]!);
    return await trialFromStaged({ version, pkg: candidate.package, dir: staged.dirs[TRIAL_LAYER]!, codeOf: deps.codeOf });
  } finally { rmSync(into, { recursive: true, force: true }); }
}
