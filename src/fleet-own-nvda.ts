/**
 * `pnpm run fleet:own-nvda` (A11-1094, A11-1134): put our NVDA on named boxes, or take it off, for a ticket that `--owner` names.
 *
 * With `--trial` it does both halves of a trial under ONE lease: the trial worker (`deploy.yml --trial`), then our NVDA, so no other ticket gets the boxes
 * in between. `--put-back` undoes both: the manifest's worker, then the pinned build of our NVDA, then the ticket's own folder on the control machine.
 *
 * ```
 * pnpm run fleet:own-nvda -- --owner=A11-932 --limit=a11y-worker-7 --trial=nvda-worker@0.30.7 --trial-core=<sha> --own-nvda-run=<run id> --allow-protocol-change
 * pnpm run fleet:own-nvda -- --put-back --owner=A11-932 --limit=a11y-worker-7 --allow-protocol-change
 * pnpm run fleet:own-nvda -- --owner=A11-932 --limit=a11y-worker-7
 * pnpm run fleet:own-nvda -- --off --owner=A11-932 --limit=a11y-worker-7
 * pnpm run fleet:own-nvda -- --fetch-pinned
 * ```
 *
 * EVERY BOX HAS THE PINNED BUILD (A11-933): `fleet:deploy` and provisioning install it. So `--off` and `--put-back` take the ticket's build off by putting the
 * pinned one back. `--fetch-pinned` touches no box: it puts the build `ansible/files/own-nvda.json` names on the control machine, where a deploy reads it. Run
 * it once after a pull request moves that pin.
 *
 * ORDER: what the command line shows, the lease, the build on the control machine with its fingerprint, both plays' gates (`--preflight`), and only then a
 * play that changes a box.
 */
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { flagValue } from "./worker-fleet-carried.ts";
import { parseTrialSpec } from "./fleet-jobs/trial.ts";
import { retakeDriftRecordFor } from "./fleet-drift-refresh.ts";
import { ownNvdaRun, parseOwnNvdaPin, type OwnNvdaPin, type OwnNvdaRun } from "./fleet-deploy-runs/own-nvda.ts";
import { STOP_STATUS, handOverRelease, hearSignals, onStopSignal, type StopSignal } from "./fleet-deploy-runs/stop.ts";
import { MOVED_ON_STATUS, playUnitName } from "./fleet-play-unit.ts";
import { onPlaneCommit, planeDeps } from "./plane-commit/run-at.ts";
import { leftOnMessage, putBackCommand, type Stopped } from "./own-nvda-trial/left-on.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "./control-plane-checkout.ts";
import { deployLeaseId, deployLeaseTtlMs, releaseDeployLease, takeOverSsh } from "./fleet-leases/deploy-lease.ts";
import { controlPlaneInvocation, sshToControlPlane } from "./control-plane-fleet.ts";
import { call as callJobService, controlPlaneTransport } from "./fleet-jobs/cli.ts";
import { DEFAULT_DIR, findOrFetch, holdPinned, wantedBuild, type BuildDeps } from "./own-nvda-trial/build.ts";
import { addOnLines, askRelease, type Verdict } from "./own-nvda-trial/release.ts";
import { discardFetched, removeTicketFolder, type Lease } from "./own-nvda-trial/remove.ts";
import { commandRefusal, deployArgs, modeOf, ownNvdaPlayArgs } from "./own-nvda-trial/play-args.ts";

const FETCH_PINNED = "--fetch-pinned";
const DISPATCHER = fileURLToPath(new URL("./fleet-playbook.ts", import.meta.url));
/** Both plays, each watched for its own half hour. */
const BOTH_PLAYS_MS = 60 * 60_000;
/** Exit statuses after which no play is left on the boxes: it succeeded, was refused, or ended having failed on some or all of them. */
const NO_PLAY_LEFT = [0, 1, 2, 3, 6, MOVED_ON_STATUS];
/** How long the second play waits for a checkout or a fleet claim that another run took after the gates were asked. */
const SECOND_PLAY_WAIT_MINUTES = 10;
const SEND_TIMEOUT_MS = 10 * 60_000;

export type OwnNvdaDeps = BuildDeps & {
  /** `fleet-playbook.ts` with these arguments; its exit status. `stopped` is aborted with the signal's name, which the play is to be passed. */
  play: (args: string[], stopped: AbortSignal) => Promise<number>;
  say: (line: string) => void;
  askRelease: (version: string, lines: string[]) => Verdict | null;
  leases: () => Lease[];
  /** `ansible/files/own-nvda.json`. */
  production: () => OwnNvdaPin;
  /** The same file as the control machine now holds it, or null when it cannot be read as a pin. */
  planeProduction: () => OwnNvdaPin | null;
};

/** The pin a file's text holds, or null when it is none. */
export const pinIn = (text: string): OwnNvdaPin | null => {
  const pin = parseOwnNvdaPin(text);
  return "refusal" in pin ? null : pin;
};

/** A file of this machine, written to `path` on the control machine over the same route every command takes. */
function sendToControlPlane(local: string, path: string): void {
  const { file, args } = controlPlaneInvocation(`cat > '${path}'`);
  const input = openSync(local, "r");
  try { execFileSync(file, args, { stdio: [input, "ignore", "inherit"], timeout: SEND_TIMEOUT_MS }); } finally { closeSync(input); }
}

function gh(args: string[], into?: string): string {
  if (!into) return execFileSync("gh", args, { encoding: "utf8" });
  const output = openSync(into, "w");
  try { execFileSync("gh", args, { stdio: ["ignore", output, "inherit"] }); } finally { closeSync(output); }
  return "";
}

function liveLeases(): Lease[] {
  const reply = callJobService(controlPlaneTransport, ["lease-list"]);
  if (!reply.reached || reply.code !== 0) throw new Error(`could not learn which boxes are leased (${reply.stderr.trim() || `exit ${reply.code}`})`);
  return (JSON.parse(reply.stdout) as { leases: Lease[] }).leases;
}

/** Without blocking, so that a signal to this command reaches the play it waits for. A play that died of a signal has no status: it reads as ssh's failure does. */
export function playDispatcher(dispatcher: string, args: string[], stopped: AbortSignal): Promise<number> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [dispatcher, ...args], { stdio: "inherit" });
    const pass = () => { child.kill(stopped.reason as StopSignal); };
    stopped.addEventListener("abort", pass, { once: true });
    const ended = (status: number | null) => {
      stopped.removeEventListener("abort", pass);
      done(status ?? 255);
    };
    child.on("error", () => ended(null));
    child.on("close", ended);
  });
}

const REAL_DEPS: OwnNvdaDeps = {
  play: (args, stopped) => playDispatcher(DISPATCHER, args, stopped),
  remote: (command: string, options?: { timeoutMs?: number }) => sshToControlPlane(command, { capture: true, ownGroup: true, ...options }),
  say: (line) => process.stderr.write(line),
  send: sendToControlPlane,
  gh,
  unzip: (archive, directory) => { execFileSync("python3", ["-I", "-m", "zipfile", "-e", archive, directory]); },
  askRelease,
  leases: liveLeases,
  production: () => (ownNvdaRun({ owner: "", off: false, pinPath: undefined }) as OwnNvdaRun).pin,
  planeProduction: () => pinIn(sshToControlPlane(`cat ${CONTROL_PLANE_CHECKOUT_PATH}/ansible/files/own-nvda.json`, { capture: true, ownGroup: true })),
};

/** What refuses the command before anything is leased. */
function refusalOf(args: string[]): string | null {
  const refusal = commandRefusal(args);
  if (refusal) return refusal;
  if (modeOf(args) === "put-back" || modeOf(args) === "off") return null;
  const run = ownNvdaRun({ owner: flagValue(args, "owner")!, off: false, pinPath: flagValue(args, "own-nvda-pin") });
  return "refusal" in run ? run.refusal : null;
}

/** `status` is the command's exit; `playLeft` whether a play may still be on the boxes; `retake` whether the drift record is to be read again. */
type Ended = { status: number; playLeft?: boolean; retake?: boolean };

const afterPlay = (status: number): Ended => ({ status, playLeft: !NO_PLAY_LEFT.includes(status) });

type Built = {
  pinPath: string | undefined; dir: string | undefined; made: string | null;
  /** The build the gates are asked about, and where it is; `production` when nothing on the command line or a pin file names another. */
  pin: OwnNvdaPin; heldIn: string; production: boolean;
};

/** The release is asked what it makes of the build: a refusal stops the production pin, and a build named by hand goes on with a warning. */
function judgeBuild(trial: string, fileList: string, named: boolean, { askRelease: ask, say }: OwnNvdaDeps): string | null {
  const spec = parseTrialSpec(trial) as { version: string }; // `commandRefusal` refused any other
  const verdict = ask(spec.version, addOnLines(fileList));
  if (verdict === null) say(`  WARNING: worker release ${spec.version} does not say which build of our NVDA it needs, so none was checked.\n`);
  if (verdict === null || verdict.accepted) return null;
  const said = `the build is ${verdict.found}, and worker release ${spec.version} needs ${verdict.needed}`;
  if (!named) return `REFUSING: ${said}.`;
  say(`  WARNING: ${said}. It is installed because it was named.\n`);
  return null;
}

/** The pin file the play is given: none for the production pin, the caller's own where it says the same, else one written to `scratch`. */
function pinFileFor({ pin, named }: { pin: OwnNvdaPin; named: boolean }, given: string | undefined, scratch: string): string | undefined {
  if (!named) return undefined;
  if (given !== undefined && JSON.stringify(wantedBuild({ runId: undefined, pinPath: given, production: pin }).pin) === JSON.stringify(pin)) return given;
  const written = join(scratch, "pin.json");
  writeFileSync(written, JSON.stringify(pin));
  return written;
}

/** The build on the control machine, as the play is to be told of it. */
function readyBuild(args: string[], { scratch, lease }: { scratch: string; lease: string }, deps: OwnNvdaDeps): Built | { refusal: string } {
  const owner = flagValue(args, "owner")!;
  const given = flagValue(args, "own-nvda-pin");
  let made: string | null = null;
  const discard = () => { if (made) discardFetched(made, { owner, ownLease: lease }, deps, deps.say); };
  try {
    const build = findOrFetch({ owner, runId: flagValue(args, "own-nvda-run"), pinPath: given, production: deps.production() }, deps);
    made = build.made;
    const trial = flagValue(args, "trial");
    const refusal = trial === undefined ? null : judgeBuild(trial, deps.remote(`cat '${build.dir}/${build.pin.fileList}'`), build.named, deps);
    if (refusal) {
      discard();
      return { refusal };
    }
    return { pinPath: pinFileFor(build, given, scratch), dir: build.dir === DEFAULT_DIR ? undefined : build.dir, made, pin: build.pin, heldIn: build.dir, production: !build.named };
  } catch (cause) {
    discard();
    return { refusal: `REFUSING: the build could not be made ready: ${(cause as Error).message}. Nothing was started.` };
  }
}

/**
 * A11-1154: the second play of a trial runs from the control machine's commit, and the production build is named by that commit's pin. Moved since the gates,
 * the play is told the build they accepted.
 */
function acceptedBuild({ pinPath, dir, pin, heldIn, production }: Built, scratch: string, { planeProduction, say }: OwnNvdaDeps): Pick<Built, "pinPath" | "dir"> {
  if (!production) return { pinPath, dir };
  let now: OwnNvdaPin | null;
  // The trial worker is already on the boxes: a read that fails must not end the run here.
  try { now = planeProduction(); } catch { now = null; }
  if (JSON.stringify(now) === JSON.stringify(pin)) return { pinPath, dir };
  say(`  the control machine ${now ? "now names another production build" : "could not be asked for its production build"} of our NVDA: the one this run checked (run ${pin.runId}) is put on.\n`);
  const written = join(scratch, "accepted-pin.json");
  writeFileSync(written, JSON.stringify(pin));
  return { pinPath: written, dir: heldIn };
}

/** How a run plays: one that has been stopped starts no other play. */
type Play = (args: string[]) => Promise<number>;

const playUnlessStopped = (stopped: AbortSignal, { play }: OwnNvdaDeps): Play => async (args) => {
  await hearSignals();
  return stopped.aborted ? STOP_STATUS[stopped.reason as StopSignal] : play(args, stopped);
};

/** Both plays' gates, before either changes a box. The first refusal ends the run. */
async function preflight(plays: string[][], play: Play): Promise<number> {
  for (const args of plays) {
    const status = await play(args);
    if (status !== 0) return status;
  }
  return 0;
}

async function putOn(args: string[], lease: string, deps: OwnNvdaDeps, play: Play): Promise<Ended> {
  const scratch = mkdtempSync(join(tmpdir(), "own-nvda-pin-"));
  try {
    const built = readyBuild(args, { scratch, lease }, deps);
    if ("refusal" in built) {
      deps.say(`${built.refusal}\n`);
      return { status: 2 };
    }
    const trial = modeOf(args) === "trial";
    const addOn = { pinPath: built.pinPath, dir: built.dir, lease };
    const refused = await preflight([...(trial ? [deployArgs(args, { lease, preflight: true })] : []), ownNvdaPlayArgs(args, { ...addOn, preflight: true })], play);
    if (refused !== 0) {
      if (built.made) discardFetched(built.made, { owner: flagValue(args, "owner")!, ownLease: lease }, deps, deps.say);
      return { status: refused };
    }
    if (trial) {
      const deployed = await play(deployArgs(args, { lease }));
      if (deployed !== 0) {
        deps.say(`  our NVDA was NOT put on: the trial worker's deploy exited ${deployed}. Put the boxes back with: ${putBackCommand(args)}\n`);
        return afterPlay(deployed);
      }
    }
    const second = trial ? { ...addOn, ...acceptedBuild(built, scratch, deps), waitMinutes: SECOND_PLAY_WAIT_MINUTES } : addOn;
    const status = await play(ownNvdaPlayArgs(args, second));
    if (status !== 0 && trial) deps.say(`  our NVDA was NOT put on (exit ${status}). Put the boxes back with: ${putBackCommand(args)}\n`);
    return afterPlay(status);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function putBack(args: string[], lease: string, deps: OwnNvdaDeps, play: Play): Promise<Ended> {
  const addOn = { off: true, lease };
  const refused = await preflight([deployArgs(args, { lease, preflight: true }), ownNvdaPlayArgs(args, { ...addOn, preflight: true })], play);
  if (refused !== 0) {
    // A second try at a box left half put back can be refused here: what is on it still needs saying.
    deps.say(leftOnMessage({ args, status: refused, play: "gates", playLeft: false }, deps.remote));
    return { status: refused };
  }
  // The worker first: a box whose trial worker no longer answers can then still be put back, since own-nvda.yml needs /health.
  const deployed = await play(deployArgs(args, { lease }));
  const status = deployed === 0 ? await play(ownNvdaPlayArgs(args, { ...addOn, waitMinutes: SECOND_PLAY_WAIT_MINUTES })) : deployed;
  // A11-1166: the deploy re-took the drift record while the boxes were still leased, so they were not read. Read again, whatever a play ended with.
  if (status !== 0) {
    const stopped: Stopped = { args, status, play: deployed === 0 ? "own-nvda.yml" : "deploy.yml", playLeft: afterPlay(status).playLeft! };
    deps.say(leftOnMessage(stopped, deps.remote));
    return { ...afterPlay(status), retake: true };
  }
  return { status: removeTicketFolder({ owner: flagValue(args, "owner")!, ownLease: lease }, deps, deps.say), retake: true };
}

/**
 * `body` under the caller's lease, or one taken for both plays. It is released, or, while a play may still be on the boxes, released by the control plane
 * once none is. The drift record is read again only after our own release: a box under a lease is skipped, and a caller's lease is the caller's to let go.
 */
async function underLease(args: string[], body: (lease: string) => Promise<Ended>, { remote, say }: OwnNvdaDeps): Promise<number> {
  const given = flagValue(args, "lease");
  if (given !== undefined) return (await body(given)).status;
  const owner = flagValue(args, "owner")!;
  const id = deployLeaseId(owner);
  const boxes = flagValue(args, "limit")!.split(",");
  const ttlMs = deployLeaseTtlMs(BOTH_PLAYS_MS);
  const lease = takeOverSsh({ id, owner, boxes, ttlMs }, remote);
  if (!lease.ok) {
    say(`REFUSING: the boxes could not all be leased: ${lease.reason}. Nothing was started.\n`);
    return 2;
  }
  let ended: Ended = { status: 1 };
  try {
    ended = await body(id);
  } finally {
    if (ended.playLeft) {
      say(`  a play may still be on the boxes (exit ${ended.status}).\n`);
      // Any box run's unit on these boxes counts, so the play's own name is not needed.
      handOverRelease({ id, chosenUnit: playUnitName("deploy.yml"), boxes, ttlMs }, remote, say);
    } else {
      releaseDeployLease(id, remote, say);
      if (ended.retake) retakeDriftRecordFor(boxes, remote);
    }
  }
  return ended.status;
}

function fetchPinned(deps: OwnNvdaDeps): number {
  const pin = deps.production();
  const fetched = holdPinned(pin, deps);
  deps.say(`  the pinned build of our NVDA (run ${pin.runId}) ${fetched ? "is now" : "already was"} in ${DEFAULT_DIR} on the control machine.\n`);
  return 0;
}

export async function ownNvdaCommand(args: string[], deps: OwnNvdaDeps = REAL_DEPS): Promise<number> {
  if (args.length === 1 && args[0] === FETCH_PINNED) return fetchPinned(deps);
  const refusal = refusalOf(args);
  if (refusal) {
    deps.say(`${refusal}\n`);
    return 2;
  }
  // A11-1163: heard here, passed to the play that runs, and no other is started; the lease is given back on the way out.
  const stop = new AbortController();
  const dispose = onStopSignal((signal) => {
    deps.say(`\n  stopped by ${signal}: no further play is started.\n`);
    stop.abort(signal);
  });
  try {
    const status = await runMode(args, deps, playUnlessStopped(stop.signal, deps));
    return stop.signal.aborted ? STOP_STATUS[stop.signal.reason as StopSignal] : status;
  } finally {
    dispose();
  }
}

async function runMode(args: string[], deps: OwnNvdaDeps, play: Play): Promise<number> {
  const mode = modeOf(args);
  if (mode === "off") {
    const lease = flagValue(args, "lease");
    const status = await play(ownNvdaPlayArgs(args, { off: true, lease }));
    return status === 0 ? removeTicketFolder({ owner: flagValue(args, "owner")!, ownLease: lease }, deps, deps.say) : status;
  }
  return underLease(args, (lease) => (mode === "put-back" ? putBack(args, lease, deps, play) : putOn(args, lease, deps, play)), deps);
}

/**
 * A11-1154: the whole command is of the control machine's commit, so that its own arguments and production pin are too. `--fetch-pinned` touches no box.
 */
async function main(given: string[]): Promise<number> {
  if (given.includes(FETCH_PINNED)) return ownNvdaCommand(given);
  const at = await onPlaneCommit({ entry: "src/fleet-own-nvda.ts", args: given, again: false }, planeDeps(REAL_DEPS.remote));
  return at.kind === "ran" ? at.status : ownNvdaCommand(at.args);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = await main(process.argv.slice(2).filter((arg) => arg !== "--"));
