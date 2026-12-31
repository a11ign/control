/**
 * THE BUILD OF OUR NVDA A RUN PUTS ON (A11-1134): found where the control machine already holds it, or fetched from its workflow run into the ticket's own
 * folder, `own-nvda-trials/<ticket>/<run id>/`. It counts as held only where its expected hashes are known and `sha256sum` there matches both files.
 *
 * The control machine holds no GitHub token, so the machine that runs the command fetches and copies. `vars.json` is written last, so a folder without it
 * is an unfinished copy. It has the shape the folders made by hand have.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseOwnNvdaPin, type OwnNvdaPin } from "../fleet-deploy-runs/own-nvda.ts";

export const DEFAULT_DIR = "/var/lib/a11y/own-nvda";
export const TRIALS_ROOT = "/var/lib/a11y/own-nvda-trials";
const KEPT_PREFIX = "/var/lib/a11y/own-nvda-";
const REPOSITORY = "a11ign/nvda-speech-stream";

/** `owner` is a ticket key and `runId` digits, both checked before they get here, so neither can leave the folder. */
export const ticketFolder = (owner: string): string => `${TRIALS_ROOT}/${owner}`;

export type BuildDeps = {
  /** A command on the control machine; its stdout. */
  remote: (command: string) => string;
  /** A file of this machine to `path` there. */
  send: (local: string, path: string) => void;
  /** `gh` on this machine. With `into`, its stdout is written to that file. */
  gh: (args: string[], into?: string) => string;
  unzip: (archive: string, directory: string) => void;
};

export type Build = {
  pin: OwnNvdaPin;
  /** Where the pin's two files are on the control machine. */
  dir: string;
  /** The folder this run copied them to, and so removes when nothing is put on after all. */
  made: string | null;
};

export type BuildAsk = { owner: string; runId: string | undefined; pinPath: string | undefined; production: OwnNvdaPin };

/** What is asked for: the run, the pin that holds its hashes where one does, and whether the play is told the pin (a build named by hand). */
export type Wanted = { runId: string; pin: OwnNvdaPin | null; named: boolean };

export function wantedBuild({ runId, pinPath, production }: Omit<BuildAsk, "owner">): Wanted {
  if (pinPath !== undefined) {
    const pin = parseOwnNvdaPin(readFileSync(pinPath, "utf8"));
    if ("refusal" in pin) throw new Error(pin.refusal);
    return { runId: pin.runId, pin, named: true };
  }
  return runId === undefined || runId === production.runId ? { runId: production.runId, pin: production, named: false } : { runId, pin: null, named: true };
}

type Place = { dir: string; pin: OwnNvdaPin };

const RUN_ID = /^[0-9]+$/;

const besideEachOther = (pin: OwnNvdaPin): OwnNvdaPin => ({ ...pin, archive: basename(pin.archive), fileList: basename(pin.fileList) });

/** The pin a kept folder's `vars.json` records for this run, or null. */
function recorded(dir: string, runId: string, remote: BuildDeps["remote"]): Place | null {
  const text = remote(`cat '${dir}/vars.json' 2>/dev/null || true`).trim();
  if (text === "") return null;
  let vars: { own_nvda_pin?: unknown };
  try { vars = JSON.parse(text) as typeof vars; } catch { return null; }
  const pin = parseOwnNvdaPin(JSON.stringify(vars.own_nvda_pin ?? null));
  return "refusal" in pin || pin.runId !== runId ? null : { dir, pin };
}

/** Where the build may already be, the likeliest first. */
function places({ runId, pin }: Wanted, owner: string, remote: BuildDeps["remote"]): Place[] {
  const kept = RUN_ID.test(runId) ? [`${ticketFolder(owner)}/${runId}`, `${KEPT_PREFIX}${runId}`] : [];
  if (pin === null) return kept.flatMap((dir) => recorded(dir, runId, remote) ?? []);
  return [{ dir: DEFAULT_DIR, pin }, ...kept.map((dir) => ({ dir, pin: besideEachOther(pin) }))];
}

/** Whether both files are there with the pin's hashes. */
function holds({ dir, pin }: Place, remote: BuildDeps["remote"]): boolean {
  const said = remote(`sha256sum '${dir}/${pin.archive}' '${dir}/${pin.fileList}' 2>/dev/null || true`);
  const sums = said.trim().split("\n").map((line) => line.split(/\s+/)[0]);
  return sums.length === 2 && sums[0] === pin.archiveSha256 && sums[1] === pin.fileListSha256;
}

const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

type Artifact = { id: number; name: string; expired: boolean; digest?: string };

/** The one add-on artifact of the run, downloaded and unpacked into `scratch`; the folder it was unpacked into. */
function download(runId: string, repository: string, scratch: string, { gh, unzip }: BuildDeps): string {
  const listed = JSON.parse(gh(["api", `repos/${repository}/actions/runs/${runId}/artifacts`])) as { artifacts: Artifact[] };
  const found = listed.artifacts.filter((artifact) => /^nvda-.*-a11ign$/.test(artifact.name) && !artifact.expired);
  if (found.length !== 1) throw new Error(`run ${runId} of ${repository} holds ${found.length} unexpired nvda-*-a11ign artifacts, not one`);
  const archive = join(scratch, "artifact.zip");
  // The header is GitHub's default. A `gh` wrapper that caches a bare `gh api <path>` by ETag answered this one with nothing and exit 0 (A11-1134).
  gh(["api", `repos/${repository}/actions/artifacts/${found[0]!.id}/zip`, "-H", "Accept: application/vnd.github+json"], archive);
  if (`sha256:${sha256(archive)}` !== found[0]!.digest) throw new Error(`the download of run ${runId} is not the artifact: its sha256 is not ${found[0]!.digest ?? "given by GitHub"}`);
  const unpacked = join(scratch, "unpacked");
  mkdirSync(unpacked);
  unzip(archive, unpacked);
  return unpacked;
}

function onlyFile(directory: string, suffix: string): string {
  const names = readdirSync(directory).filter((name) => name.endsWith(suffix));
  if (names.length !== 1) throw new Error(`the artifact holds ${names.length} ${suffix} files, not one`);
  return names[0]!;
}

/** The pin of what was unpacked. With a pin that was asked for, its hashes must be the files'. */
function pinOfFiles(unpacked: string, { runId, pin }: Wanted, repository: string): OwnNvdaPin {
  const archive = onlyFile(unpacked, ".zip");
  const fileList = onlyFile(unpacked, ".files.sha256");
  const found = parseOwnNvdaPin(JSON.stringify({ repository, runId, artifact: archive.slice(0, -".zip".length),
    archive, archiveSha256: sha256(join(unpacked, archive)), fileList, fileListSha256: sha256(join(unpacked, fileList)) }));
  if ("refusal" in found) throw new Error(found.refusal);
  if (pin && (found.archiveSha256 !== pin.archiveSha256 || found.fileListSha256 !== pin.fileListSha256)) {
    throw new Error(`run ${runId}'s artifact does not have the pin's hashes`);
  }
  return pin ? { ...pin, archive, fileList } : found;
}

/** Remove the folder a run made, and the ticket's own when that leaves it empty. */
export function removeMade(folder: string, remote: BuildDeps["remote"]): void {
  remote(`rm -rf '${folder}' && rmdir '${folder.slice(0, folder.lastIndexOf("/"))}' 2>/dev/null || true`);
}

/** Copy the two files, hash them again where they landed, and only then say they are there. */
function copyAcross(unpacked: string, { dir, pin }: Place, scratch: string, deps: BuildDeps): void {
  deps.remote(`mkdir -p '${dir}' && rm -f '${dir}/vars.json'`);
  for (const name of [pin.archive, pin.fileList]) deps.send(join(unpacked, name), `${dir}/${name}`);
  if (!holds({ dir, pin }, deps.remote)) throw new Error(`the copy in ${dir} does not have the hashes of what was sent`);
  const vars = join(scratch, "vars.json");
  writeFileSync(vars, `${JSON.stringify({ own_nvda_pin: pin, own_nvda_archive_dir: dir }, null, 2)}\n`);
  deps.send(vars, `${dir}/vars.json`);
}

function fetchBuild(wanted: Wanted, owner: string, deps: BuildDeps): Build {
  if (!RUN_ID.test(wanted.runId)) throw new Error(`the build of run ${wanted.runId} is not held, and that is no run id to fetch`);
  const repository = wanted.pin?.repository ?? REPOSITORY;
  const scratch = mkdtempSync(join(tmpdir(), "own-nvda-fetch-"));
  const dir = `${ticketFolder(owner)}/${wanted.runId}`;
  try {
    const unpacked = download(wanted.runId, repository, scratch, deps);
    const pin = pinOfFiles(unpacked, wanted, repository);
    try {
      copyAcross(unpacked, { dir, pin }, scratch, deps);
    } catch (error) {
      removeMade(dir, deps.remote);
      throw error;
    }
    return { pin, dir, made: dir };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The pinned build in the folder every deploy reads (A11-933); whether it had to be fetched. The files of the pin before it, which have the same names, are replaced. */
export function holdPinned(pin: OwnNvdaPin, deps: BuildDeps): boolean {
  const place = { dir: DEFAULT_DIR, pin };
  if (holds(place, deps.remote)) return false;
  const scratch = mkdtempSync(join(tmpdir(), "own-nvda-fetch-"));
  try {
    const wanted = { runId: pin.runId, pin, named: false };
    const unpacked = download(pin.runId, pin.repository, scratch, deps);
    copyAcross(unpacked, { dir: DEFAULT_DIR, pin: pinOfFiles(unpacked, wanted, pin.repository) }, scratch, deps);
    return true;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The build asked for, on the control machine and hashed there. Throws what refuses it. */
export function findOrFetch(ask: BuildAsk, deps: BuildDeps): Build & { named: boolean } {
  const wanted = wantedBuild(ask);
  const held = places(wanted, ask.owner, deps.remote).find((place) => holds(place, deps.remote));
  return { ...(held ? { ...held, made: null } : fetchBuild(wanted, ask.owner, deps)), named: wanted.named };
}
