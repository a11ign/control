/**
 * ENDS THE TRIAL ON A BOX WHOSE HOLDER WAS ASKED AND DID NOT ANSWER (A11-1092), from the agents host, once a minute by a user timer
 * (`ansible/fleet-trial-ends-schedule.yml`).
 *
 *     node src/fleet-trial-waits/end-idle.ts
 *
 * One firing ends at most one trial. The control machine says which (`trial-end-next`, which has already booked the box), this runs the ordinary way back to
 * production for that one box, and tells the control machine how it went (`trial-end-done`). It runs here because `fleet:deploy` is made to be started from a
 * host that reaches the control machine over ssh, and the read-back, the clearing of the trial record and the drift record are all in that command.
 */
import { spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { controlPlaneTransport, loadFleetEnv } from "../fleet-jobs/route.ts";
import { playUnitName, startedMessage } from "../fleet-play-unit.ts";
import type { EndDoneAnswer, EndNextAnswer, EndOutcome } from "./commands.ts";

/** Held equal to `END_DEPLOY_MS` of `commands.ts` by a test, which the lease outlasts: importing that module would bring the whole decision with it. */
export const DEPLOY_LIMIT_MS = 45 * 60_000;
const CALL_TIMEOUT_MS = 60_000;
const REPORT_TRIES = 3;
const REASON_LIMIT = 200;

export type Ran = { status: number | null; output: string };

export type EndIdleDeps = {
  /** One remote command of the control machine's: its stdout, or a throw that says why there is none. */
  call: (args: string[]) => string;
  deploy: (args: string[]) => Promise<Ran>;
  log: (line: string) => void;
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
  if (!playStarted(ran.output)) return "not-started";
  return ran.status === 0 ? "ok" : "failed";
}

const deployArgs = (box: string): string[] => ["run", "fleet:deploy", "--", `--limit=${box}`, "--allow-protocol-change"];

function report(box: string, outcome: EndOutcome, reason: string, { call, log }: EndIdleDeps): boolean {
  const args = ["trial-end-done", box, outcome, ...(outcome === "ok" ? [] : [reason])];
  for (let attempt = 1; attempt <= REPORT_TRIES; attempt += 1) {
    try {
      JSON.parse(call(args)) as EndDoneAnswer;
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
  const { box, holder } = next.end;
  // It becomes a word of a command line, so it is a box's name and nothing else.
  if (!/^[A-Za-z0-9-]+$/.test(box)) {
    deps.log(`refusing a box name that is not one: ${JSON.stringify(box)}`);
    return 1;
  }
  deps.log(`${box}: ${holder} was asked and did not answer; putting it back to production`);
  const ran = await deps.deploy(deployArgs(box)).catch((error: unknown): Ran => ({ status: null, output: (error as Error).message }));
  const outcome = outcomeOf(ran);
  const reason = outcome === "ok" ? "" : reasonOf(ran);
  deps.log(`${box}: ${outcome}${reason && `: ${reason}`}`);
  return report(box, outcome, reason, deps) ? 0 : 1;
}

function callControlPlane(args: string[]): string {
  const { file, args: argv } = controlPlaneTransport(args);
  const run = spawnSync(file, argv, { encoding: "utf8", timeout: CALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(run.error?.message ?? (run.stderr.trim().split("\n").at(-1) || `exit ${run.status}`));
  return run.stdout;
}

/** `pnpm` in this checkout, its output passed on to the journal as it comes and kept to be judged. */
function deployHere(args: string[]): Promise<Ran> {
  return new Promise((done, failed) => {
    const child = spawn("pnpm", args, { cwd: resolve(import.meta.dirname, "../.."), stdio: ["ignore", "pipe", "pipe"], timeout: DEPLOY_LIMIT_MS });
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
  process.exitCode = await endIdle({ call: callControlPlane, deploy: deployHere, log: (line) => process.stdout.write(`${line}\n`) });
}
