/**
 * ENDS THE TRIAL ON A BOX WHOSE HOLDER WAS ASKED AND DID NOT ANSWER (A11-1092), from the agents host, once a minute by a user timer
 * (`ansible/fleet-trial-ends-schedule.yml`).
 *
 *     node src/fleet-trial-waits/end-idle.ts
 *
 * One firing ends at most one trial. The control machine says which (`trial-end-next`, which has already booked the box), this runs the ordinary way back to
 * production for that one box, and tells the control machine how it went (`trial-end-done`). It runs here because `fleet:deploy` is made to be started from a
 * host that reaches the control machine over ssh, and the read-back, the clearing of the trial record and the drift record are all in that command.
 *
 * `fleet:deploy` refuses every write while any box of the fleet is off the network, and a write to a box the idle power-off switched off (`asleep`). A put-back
 * changes one box, so each OTHER box it is held on is named with `--allow-offline`, and the box itself is woken first. A play that may still be running is reported to nobody: its
 * lease lapses by itself, and the pass after that reads the box's trial record.
 *
 * The box is booked until `trial-end-done` is accepted, so the drift record the deploy re-takes skips it. It is taken again after that (A11-1166).
 */
import { spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sshToControlPlane } from "../control-plane-fleet.ts";
import { retakeDriftRecordFor } from "../fleet-drift-refresh.ts";
import { controlPlaneTransport, loadFleetEnv } from "../fleet-jobs/route.ts";
import { playUnitName, startedMessage } from "../fleet-play-unit.ts";
import type { EndNextAnswer, EndOutcome } from "./commands.ts";

/** Held equal to `END_DEPLOY_MS` of `commands.ts` by a test, which the lease outlasts: importing that module would bring the whole decision with it. */
export const DEPLOY_LIMIT_MS = 45 * 60_000;
const CALL_TIMEOUT_MS = 60_000;
const REPORT_TRIES = 3;
const REASON_LIMIT = 200;

type Booked = { box: string; lease: string };

/** How a command of this checkout ended. `neverRan` is one that could not be started at all. */
export type Ran = { status: number | null; output: string; neverRan?: boolean };

export type EndIdleDeps = {
  /** One remote command of the control machine's: its stdout, or a throw that says why there is none. */
  call: (args: string[]) => string;
  /** `pnpm <args>` in this checkout, stopped after `timeoutMs`. */
  pnpm: (args: string[], timeoutMs: number) => Promise<Ran>;
  log: (line: string) => void;
  /** Reads the drift of these boxes again, once nothing books them. */
  retake: (boxes: string[]) => void;
  now?: () => number;
};

/** What `fleet:deploy` prints once its play is started. A start whose answer ssh lost may be running too. */
const STARTED = startedMessage({ unit: playUnitName("deploy.yml"), host: "" }).split(" on ")[0]!;
const MAY_HAVE_STARTED = /deploy\.yml FAILED TO START \(exit (255|\?)\)/;

export const playStarted = (output: string): boolean => output.includes(STARTED.trim()) || MAY_HAVE_STARTED.test(output);

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, REASON_LIMIT);

/** Why the put-back did not work, in one line. The play's own words for a box with our NVDA are long, so they are said here. */
export function reasonOf({ status, output }: Ran): string {
  if (output.includes("own-nvda.yml")) {
    return "the release refuses this box's build of our NVDA (ansible/tasks/verify-own-nvda.yml): see own-nvda.yml, which can reboot the box and is not run by this program";
  }
  const lines = output.split("\n").map((line) => line.trim()).filter(Boolean);
  const said = lines.find((line) => /^(REFUSING|fatal:)|FAILED/.test(line)) ?? lines.at(-1) ?? "it printed nothing";
  return oneLine(`${status === null ? "fleet:deploy was stopped" : `fleet:deploy exit ${status}`}: ${said}`);
}

export function outcomeOf(ran: Ran): EndOutcome {
  if (ran.neverRan || !playStarted(ran.output)) return "not-started";
  return ran.status === 0 ? "ok" : "failed";
}

/** A play that started and printed no recap was not seen to end; nor was anything a stopped `fleet:deploy` had under way. */
export const mayStillRun = (ran: Ran): boolean => !ran.neverRan && (ran.status === null || (ran.status !== 0 && playStarted(ran.output) && !ran.output.includes("PLAY RECAP")));

/** The boxes `fleet:deploy` says it is held on (`holdRefusal` of `fleet-playbook.ts`) or refuses as asleep (`asleepRefusal`, A11-1108), or none. */
export function heldBoxes(output: string): string[] {
  const held = output.includes("holds this write at layer 2") ? [...output.matchAll(/^ *(?:off the network|unknown): +(.+)$/gm)] : [];
  return [...held, ...output.matchAll(/^REFUSING \S+: asleep: ([^.\n]+)\./gm)].flatMap(([, names]) => names!.split(", "))
    .filter((name) => /^[A-Za-z0-9-]+$/.test(name) && name !== "none");
}

/** The lease `trial-end-next` took on the box: held equal to `endHolder` of `decide.ts` by a test, which would bring the whole decision with it. */
export const endLease = (box: string, ask: string): string => `fleet-trial-end:${box}:${ask}`;

const deployArgs = ({ box, lease }: Booked, allowOffline: string[]): string[] =>
  ["run", "fleet:deploy", "--", `--limit=${box}`, `--lease=${lease}`, "--allow-protocol-change", ...allowOffline.map((name) => `--allow-offline=${name}`)];

const ran = (args: string[], timeoutMs: number, { pnpm }: EndIdleDeps): Promise<Ran> =>
  pnpm(args, timeoutMs).catch((error: unknown): Ran => ({ status: null, output: (error as Error).message, neverRan: true }));

/**
 * The put-back of one box. The deploy wakes this box itself (A11-1163). Refused for OTHER boxes off the network or asleep, it asks once more, naming them.
 * Both asks share one limit, which the box's lease outlasts.
 */
async function putBack(booked: Booked, deps: EndIdleDeps): Promise<Ran> {
  const { box } = booked;
  const { now = Date.now } = deps;
  const until = now() + DEPLOY_LIMIT_MS;
  const deploy = (allowOffline: string[]): Promise<Ran> => ran(deployArgs(booked, allowOffline), until - now(), deps);
  const first = await deploy([]);
  const others = heldBoxes(first.output).filter((name) => name !== box);
  return outcomeOf(first) !== "not-started" || others.length === 0 ? first : deploy(others);
}

function report(box: string, outcome: EndOutcome, reason: string, { call, log }: EndIdleDeps): boolean {
  const args = ["trial-end-done", box, outcome, ...(outcome === "ok" ? [] : [reason])];
  for (let attempt = 1; attempt <= REPORT_TRIES; attempt += 1) {
    try {
      call(args); // a refusal or an unreachable control machine throws
      return true;
    } catch (error) { log(`${box}: the result was not recorded (try ${attempt} of ${REPORT_TRIES}): ${(error as Error).message}`); }
  }
  return false;
}

/** One firing. Exit 0 when it did what there was to do, a put-back that did not work included; 1 when the control machine could not be asked or told. */
export async function endIdle(deps: EndIdleDeps): Promise<number> {
  let next: EndNextAnswer;
  try { next = JSON.parse(deps.call(["trial-end-next"])) as EndNextAnswer; } catch (error) {
    deps.log(`could not ask which trial may end: ${(error as Error).message}`);
    return 1;
  }
  if (next.unread !== null) deps.log(`no trial is ended, because the fleet could not be read: ${next.unread}`);
  if (next.end === null) return 0;
  const { box, holder, ask } = next.end;
  // It becomes a word of a command line, so it is a box's name and nothing else.
  if (!/^[A-Za-z0-9-]+$/.test(box) || !/^[A-Za-z0-9._-]+$/.test(ask)) {
    deps.log(`refusing a box name that is not one: ${JSON.stringify(box)}`);
    return 1;
  }
  deps.log(`${box}: ${holder} was asked and did not answer; putting it back to production`);
  const done = await putBack({ box, lease: endLease(box, ask) }, deps);
  if (mayStillRun(done)) {
    deps.log(`${box}: the play may still be running, so the box stays booked until its lease lapses: ${reasonOf(done)}`);
    return 0;
  }
  const outcome = outcomeOf(done);
  const reason = outcome === "ok" ? "" : reasonOf(done);
  deps.log(`${box}: ${outcome}${reason && `: ${reason}`}`);
  if (!report(box, outcome, reason, deps)) return 1;
  if (outcome !== "not-started") deps.retake([box]);
  return 0;
}

function callControlPlane(args: string[]): string {
  const { file, args: argv } = controlPlaneTransport(args);
  const run = spawnSync(file, argv, { encoding: "utf8", timeout: CALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(run.error?.message ?? (run.stderr.trim().split("\n").at(-1) || `exit ${run.status}`));
  return run.stdout;
}

/** `pnpm` in this checkout, its output passed on to the journal as it comes and kept to be judged. */
export function pnpmHere(args: string[], timeoutMs: number): Promise<Ran> {
  return new Promise((done, failed) => {
    const child = spawn("pnpm", args, { cwd: resolve(import.meta.dirname, "../.."), stdio: ["ignore", "pipe", "pipe"], timeout: Math.max(1, timeoutMs) });
    let output = "";
    const keep = (chunk: Buffer): void => { output += chunk; process.stdout.write(chunk); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", failed);
    child.on("close", (status) => done({ status, output }));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ? realpathSync(process.argv[1]) : "").href) {
  loadFleetEnv();
  const retake = (boxes: string[]): void => retakeDriftRecordFor(boxes, sshToControlPlane);
  process.exitCode = await endIdle({ call: callControlPlane, pnpm: pnpmHere, retake, log: (line) => process.stdout.write(`${line}\n`) });
}
