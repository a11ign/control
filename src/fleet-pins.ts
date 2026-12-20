// @ts-check
/**
 * THE VERSIONS THE FLEET RUNS, AND THE ONE READER OF THEM (A11-205).
 *
 * `deploy-pins.json` says what control deploys. It also says what every box runs: the Windows release and build (and the cumulative update
 * that produces it), Edge, NVDA and Node. They are written there and nowhere else. The worker role derives its Edge and Node installs from
 * the file (`ansible/roles/worker/defaults/main.yml`), and `fleet:status` compares every box with it. A box that differs is OFF THE MANIFEST,
 * whichever other box it agrees with: a fleet that drifted together reads as clean when boxes are only compared with each other.
 *
 * The worker CODE a box serves is not written down. It is the hash of the pinned `nvda-worker` release (`layerCodeVersion`), the same hasher
 * `deploy.yml` reads back, so the manifest holds the release and not a hash that could disagree with it.
 *
 * Nothing here reads a box or moves one. Imports `node:` modules and control's own layer resolver only, so `control-has-no-dependencies.test.ts`
 * holds. Like `parseDeployPins`, a pin that cannot be read is a refusal naming the first thing wrong with it, never a default.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { layerCodeVersion, layerDeclaration, layersRootOf } from "./layer-checkouts.ts";
import { DEPLOY_PINS_PATH, readDeployPins } from "./layer-pins.ts";
import type { DeployPins } from "./layer-pins.ts";

export type FleetPins = {
  windows: { release: string; build: string; kb: string; };
  edge: { version: string; msiUrl: string; msiSha256: string; };
  nvda: { version: string; };
  node: { version: string; sha256: { x64: string; arm64: string; }; };
};

/** The five things `fleet:status` reads off every box, named as its lines name them, with what the manifest wants of each. */
export const DRIFT_FIELDS = ["Windows", "Edge", "NVDA", "Worker code", "Display"] as const;
export type DriftField = (typeof DRIFT_FIELDS)[number];
export type ExpectedFleet = Record<DriftField, string>;

const RELEASE = /^\d{2}H\d$/;
const WINDOWS_BUILD = /^\d+\.\d+$/;
const KB = /^KB\d{6,8}$/;
const EDGE_VERSION = /^\d+\.\d+\.\d+\.\d+$/;
const NVDA_VERSION = /^\d{4}\.\d+(\.\d+)?$/;
const NODE_VERSION = /^v\d+\.\d+\.\d+$/;
const SHA256 = /^[0-9a-f]{64}$/;
const HTTPS_URL = /^https:\/\/[^\s"]+$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The first refusal over one section of the manifest (`where` is its path, such as `node.sha256`): it must be an object, and each key must match its pattern. */
function sectionRefusal(section: unknown, where: string, keys: Record<string, [RegExp, string]>): string | null {
  if (!isObject(section)) return `deploy-pins.json declares no \`${where}\`: the fleet's ${where} version is written there and nowhere else`;
  for (const [key, [pattern, shape]] of Object.entries(keys)) {
    const value = section[key];
    if (typeof value !== "string" || !pattern.test(value)) return `deploy-pins.json ${where}.${key} is ${JSON.stringify(value)}, not ${shape}`;
  }
  return null;
}

/** The manifest's top-level object, or the refusal that it is not one. */
function manifestObject(text: string): { manifest: Record<string, unknown>; } | { refusal: string; } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { refusal: `deploy-pins.json is not JSON (${cause instanceof Error ? cause.message : String(cause)})` };
  }
  return isObject(parsed) ? { manifest: parsed } : { refusal: "deploy-pins.json is not an object" };
}

const EDGE_KEYS: Record<string, [RegExp, string]> = {
  version: [EDGE_VERSION, "an exact four-part Edge version"],
  msiUrl: [HTTPS_URL, "an https URL"],
  msiSha256: [SHA256, "a sha256 in lowercase hex: the pin is a fact about the bytes, not about a hostname"],
};

/**
 * The Edge pin alone, judged on its own: a reader that wants one section is not stopped by a fault in another (the fleet watch wants only Edge, and
 * a malformed NVDA entry is not a reason to stop its tick).
 */
export function parseEdgePin(text: string): { edge: FleetPins["edge"]; } | { refusal: string; } {
  const read = manifestObject(text);
  if ("refusal" in read) return read;
  const refusal = sectionRefusal(read.manifest.edge, "edge", EDGE_KEYS);
  if (refusal !== null) return { refusal };
  const { version, msiUrl, msiSha256 } = read.manifest.edge as FleetPins["edge"];
  return { edge: { version, msiUrl, msiSha256 } };
}

/** The whole manifest as text, or the refusal naming the first thing wrong with it. */
export function parseFleetPins(text: string): { pins: FleetPins; } | { refusal: string; } {
  const read = manifestObject(text);
  if ("refusal" in read) return read;
  const parsed = read.manifest;
  const { windows, edge, nvda, node } = parsed;
  const refusal = sectionRefusal(windows, "windows", {
      release: [RELEASE, "a Windows release such as <yy>H<n>"],
      build: [WINDOWS_BUILD, "a <CurrentBuild>.<UBR> build number"],
      kb: [KB, "a cumulative update KB (KB followed by digits): without it an upgrade lands on the newest update of the day"],
    })
    ?? sectionRefusal(edge, "edge", EDGE_KEYS)
    ?? sectionRefusal(nvda, "nvda", { version: [NVDA_VERSION, "a <year>.<n> or <year>.<n>.<n> NVDA version"] })
    ?? sectionRefusal(node, "node", { version: [NODE_VERSION, "a v<semver> Node version"] })
    ?? sectionRefusal((node as Record<string, unknown>).sha256, "node.sha256", {
      x64: [SHA256, "a sha256 in lowercase hex"],
      arm64: [SHA256, "a sha256 in lowercase hex"],
    });
  if (refusal !== null) return { refusal };
  const w = windows as FleetPins["windows"], e = edge as FleetPins["edge"], n = node as FleetPins["node"];
  return { pins: {
    windows: { release: w.release, build: w.build, kb: w.kb },
    edge: { version: e.version, msiUrl: e.msiUrl, msiSha256: e.msiSha256 },
    nvda: { version: (nvda as FleetPins["nvda"]).version },
    node: { version: n.version, sha256: { x64: n.sha256.x64, arm64: n.sha256.arm64 } },
  } };
}

/** `parseFleetPins` over the file, throwing the refusal: nothing that compares a box with the manifest can go on without it. */
export function readFleetPins(path: string = DEPLOY_PINS_PATH): FleetPins {
  const read = parseFleetPins(readFileSync(path, "utf8"));
  if ("refusal" in read) throw new Error(read.refusal);
  return read.pins;
}

/**
 * What `fleet:status` wants of every box. The worker code is derived from the pinned `nvda-worker` release, not written down, and a hash that
 * cannot be derived THROWS: a drift check with no expected code would pass every box. The display is read from the worker role's defaults, and a
 * `worker_display_mode` that cannot be read THROWS for the same reason (A11-762: a box on 1024x768 captured the narrow layout of two pages).
 */
export async function expectedFleetOf(pins: FleetPins, codeOf: (layer: string) => Promise<string> = layerCodeVersion,
  displayOf: () => string = readWorkerDisplayMode): Promise<ExpectedFleet> {
  return { Windows: pins.windows.build, Edge: pins.edge.version, NVDA: pins.nvda.version, "Worker code": await codeOf("nvda-worker"), Display: displayOf() };
}

/** The worker role's defaults: the one place the fleet's display mode is written (`worker_display_mode`). */
export const WORKER_DEFAULTS_PATH = fileURLToPath(new URL("../ansible/roles/worker/defaults/main.yml", import.meta.url));

/**
 * The display every box is pinned to, as `<width>x<height>` (the form a box's `/health` `displayMode` reports), or the refusal naming what is wrong with
 * `worker_display_mode`. It is READ from the role's defaults and never restated: that file is what the provision stamp hashes and what `display.yml` applies.
 */
export function parseWorkerDisplayMode(text: string): { display: string; } | { refusal: string; } {
  const block = /^worker_display_mode:[ \t]*\r?\n((?:[ \t]+\S.*\r?\n?)+)/m.exec(text)?.[1];
  if (block === undefined) return { refusal: "ansible/roles/worker/defaults/main.yml declares no `worker_display_mode`: the fleet's display is written there and nowhere else" };
  const width = /^[ \t]+width:[ \t]*(\d+)[ \t]*(?:#.*)?$/m.exec(block)?.[1];
  const height = /^[ \t]+height:[ \t]*(\d+)[ \t]*(?:#.*)?$/m.exec(block)?.[1];
  if (width === undefined || height === undefined) return { refusal: "ansible/roles/worker/defaults/main.yml `worker_display_mode` must declare a numeric `width` and `height`" };
  return { display: `${Number(width)}x${Number(height)}` };
}

/** `parseWorkerDisplayMode` over the file, throwing the refusal: a drift check with no expected display would pass every box. */
export function readWorkerDisplayMode(path: string = WORKER_DEFAULTS_PATH): string {
  const read = parseWorkerDisplayMode(readFileSync(path, "utf8"));
  if ("refusal" in read) throw new Error(read.refusal);
  return read.display;
}

const ROOT = layersRootOf(fileURLToPath(new URL("../", import.meta.url)));

/**
 * Why a layer's worker code cannot be derived from what this host holds, or `null` when it can.
 *
 * Without a checkout of the layer, `layerCodeVersion` answers from the release INSTALLED under `node_modules`, and nothing there says it is the pinned one.
 * A host that has not run `pnpm install --frozen-lockfile` since a pin moved would hash the old release, and the boxes still serving it would read as on
 * the manifest. So the installed version must be the pinned version, or the expectation is refused with the install that fixes it. A host that holds a
 * checkout, or no install at all, is `layerCodeVersion`'s to judge: it hashes the tree, or names what is missing.
 */
export function installedReleaseRefusal(layer: string, { root = ROOT, pins = readDeployPins(), checkoutAt = (dir: string) => existsSync(dir) }:
  { root?: string; pins?: DeployPins; checkoutAt?: (dir: string) => boolean; } = {}): string | null {
  const pinned = Object.hasOwn(pins.layers, layer) ? pins.layers[layer] : undefined;
  if (pinned === undefined || checkoutAt(layerDeclaration(layer).dir)) return null;
  const manifestPath = join(root, "node_modules", pinned.package, "package.json");
  if (!existsSync(manifestPath)) return null;
  const installed = (JSON.parse(readFileSync(manifestPath, "utf8")) as { version?: unknown; }).version;
  if (installed === pinned.version) return null;
  return `${pinned.package}@${String(installed)} is installed here and deploy-pins.json pins ${pinned.version}, so the worker code a box should serve cannot be derived: `
    + "run `pnpm install --frozen-lockfile`";
}

/** The worker code of a layer as this host can derive it, or a THROW naming why it cannot. */
async function derivedWorkerCode(layer: string): Promise<string> {
  const refusal = installedReleaseRefusal(layer);
  if (refusal !== null) throw new Error(refusal);
  return layerCodeVersion(layer);
}

let real: Promise<ExpectedFleet> | undefined;

/** The real manifest's expectation, read once per process: every `fleetStatus` in a test run would otherwise hash the worker's sources again. */
export function readExpectedFleet(): Promise<ExpectedFleet> {
  return (real ??= expectedFleetOf(readFleetPins(), derivedWorkerCode));
}
