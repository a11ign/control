// no-token: gh -- `runBehindTheGates` runs with `ssh`, the claim and `exit` injected; nothing reaches the fleet-hold read, which is the only `gh` call.
/**
 * A CONTROL MACHINE IN A DIRECTORY (A11-1094), for the runs that go side by side. The commands this command sends run under a real `sh`, against the real
 * fleet lock, lease ledger, trial file and start check. The two host service commands are stand-ins over a file of units; no play runs.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { lockTakeStep, runBehindTheGates, startPlaybookUnit, type GatedRun, type GatedRunDeps } from "../fleet-playbook.ts";
import { FLEET_LOCK_PATH, expireFleetLock, takeFleetLock, type LockTransport } from "../fleet-lock.ts";
import { CONTROL_PLANE_CHECKOUT_PATH } from "../control-plane-checkout.ts";
import { TRIALS_DIR, parseTrials, type TrialRecord } from "../fleet-trials.ts";
import { LeaseLedger } from "../fleet-leases/ledger.ts";
import { ledgerPathIn } from "../fleet-leases/paths.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
export const TRIAL = { package: "@a11ign/screenreader-worker", version: "9.9.9", code: "e0750baae1d7c498", core: "7".repeat(40) };

export type Unit = { description: string; active: string; sub: string; invocation: string };

const FAKE_SYSTEMCTL = `
const fs = require("fs");
const [file, verb, ...args] = process.argv.slice(2);
const units = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => fs.writeFileSync(file, JSON.stringify(units));
const full = (name) => (name.endsWith(".service") ? name : name + ".service");
const names = []; const props = []; let states = null; let value = false;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "-p") props.push(args[++i]);
  else if (args[i] === "--value") value = true;
  else if (args[i].startsWith("--state=")) states = args[i].slice(8).split(",");
  else if (!args[i].startsWith("-")) names.push(full(args[i]));
}
if (verb === "list-units") {
  const matches = (name) => names.some((pattern) => new RegExp("^" + pattern.split("*").map((part) => part.split(".").join("[.]")).join(".*") + "$").test(name));
  for (const [name, unit] of Object.entries(units)) if (matches(name) && (!states || states.includes(unit.sub) || states.includes(unit.active))) console.log(name + " loaded " + unit.active + " " + unit.sub);
}
if (verb === "show") {
  const unit = units[names[0]] || { description: "", active: "inactive", sub: "dead", invocation: "" };
  const all = { InvocationID: unit.invocation, ActiveState: unit.active, SubState: unit.sub, ExecMainStatus: "0", Description: unit.description,
    ExecMainStartTimestamp: "@" + Math.floor(Date.now() / 1000) };
  for (const prop of props) console.log(value ? all[prop] : prop + "=" + all[prop]);
}
if (verb === "stop") { for (const name of names) delete units[name]; save(); }
`;

const FAKE_SYSTEMD_RUN = `
const fs = require("fs");
const [file, ...args] = process.argv.slice(2);
// A11-1163: the unit that releases a stopped deploy's lease is run for real, detached, with the paths of this control machine.
if (args.includes("/bin/sh")) {
  const script = Buffer.from(/echo ([A-Za-z0-9+/=]+) /.exec(args[args.length - 1])[1], "base64").toString();
  const local = script
    .replace(/cd \\/root\\/control && \\/usr\\/bin\\/node --import \\S+ /g, "cd '" + process.env.FAKE_REPO + "' && '" + process.execPath + "' ")
    .split("/root/control").join(process.env.A11Y_FLEET_LEASES_DIR + "/checkout");
  require("child_process").spawn("sh", ["-c", local], { detached: true, stdio: "ignore" }).unref();
  process.exit(0);
}
const units = JSON.parse(fs.readFileSync(file, "utf8"));
const of = (flag) => (args.find((a) => a.startsWith(flag)) || flag).slice(flag.length);
units[of("--unit=") + ".service"] = { description: of("--description="), active: "active", sub: "running", invocation: String(process.pid) + Date.now() };
fs.writeFileSync(file, JSON.stringify(units));
`;

class Exit extends Error {
  status: number;
  constructor(status: number) { super(`exit ${status}`); this.status = status; }
}
/** The unit is started and followed: what comes after is another test's. */
class Started extends Error {}

export type Run = {
  /** Which operator's command this is: its claims and leases are its own. */
  holder: string; boxes?: string; chosen?: string; owner?: string | null; waitMinutes?: number; lease?: string; ownNvda?: GatedRun["ownNvda"];
  /** What happens while the command sleeps between two looks. */
  onWait?: () => unknown;
  /** A11-1163: what the run is given beyond the above, and what it reaches outside the process for. */
  over?: Partial<GatedRun>;
  deps?: Partial<GatedRunDeps>;
  /** Let what the run says reach this process's own streams, for a run that is itself a process of a test. */
  echo?: boolean;
  /** Added to this command's clock, so that a deadline is seconds away. */
  clockOffsetMs?: number;
};

export type Ran = { status: number; out: string; unit: string | null };

/** `existing` is another process's control machine, to run against and not to set up. */
export function controlMachine(existing?: string) {
  const root = existing ?? mkdtempSync(join(tmpdir(), "control-machine-"));
  const unitsFile = join(root, "units.json");
  const trialsPath = join(root, "trials", "trials.json");
  for (const dir of ["bin", "run", "trials", "checkout/runs"]) mkdirSync(join(root, dir), { recursive: true });
  if (existing === undefined) writeFileSync(unitsFile, "{}");
  for (const [name, script] of existing === undefined ? [["systemctl", FAKE_SYSTEMCTL], ["systemd-run", FAKE_SYSTEMD_RUN]] as const : []) {
    writeFileSync(join(root, "bin", `${name}.cjs`), script);
    writeFileSync(join(root, "bin", name), `#!/bin/sh\nexec '${process.execPath}' '${join(root, "bin", `${name}.cjs`)}' '${unitsFile}' "$@"\n`);
    chmodSync(join(root, "bin", name), 0o755);
  }
  const env = { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, A11Y_FLEET_LEASES_DIR: root, FAKE_REPO: REPO };
  const local = (command: string): string => command
    .replace(/^cd \/root\/control && \/usr\/bin\/node --import \S+ /, `cd '${REPO}' && '${process.execPath}' `)
    .replaceAll("/run/", `${root}/run/`).replaceAll(CONTROL_PLANE_CHECKOUT_PATH, `${root}/checkout`).replaceAll(TRIALS_DIR, `${root}/trials`);
  // What the control machine says on stderr reaches the operator's terminal, as ssh passes it through.
  const sh = (command: string): string => {
    const ran = spawnSync("sh", ["-c", local(command)], { encoding: "utf8", env });
    if (ran.stderr) process.stderr.write(ran.stderr);
    if (ran.status !== 0) throw Object.assign(new Error(ran.stderr), { status: ran.status });
    return ran.stdout;
  };
  const units = (): Record<string, Unit> => JSON.parse(readFileSync(unitsFile, "utf8")) as Record<string, Unit>;
  const setUnit = (name: string, unit: Partial<Unit>): void => {
    const all = units();
    all[name] = Object.assign({ description: "", active: "active", sub: "running", invocation: "i" }, all[name], unit);
    writeFileSync(unitsFile, JSON.stringify(all));
  };
  const ledger = new LeaseLedger(ledgerPathIn(root));
  const lockFile = FLEET_LOCK_PATH.replace(CONTROL_PLANE_CHECKOUT_PATH, `${root}/checkout`);
  return {
    root, ledger, units, setUnit, sh,
    held: () => ledger.held(),
    claims: (): { operation: string; holder: string; boxes?: string[]; waiting?: boolean; endedAt?: number }[] =>
      (existsSync(lockFile) ? (JSON.parse(readFileSync(lockFile, "utf8")) as { claims: [] }).claims : []),
    records: (): TrialRecord[] => (parseTrials(existsSync(trialsPath) ? readFileSync(trialsPath, "utf8") : "") as { records: TrialRecord[] }).records,
    /** The play ended by itself: `--remain-after-exit` leaves the unit `active`, its sub-state `exited`. */
    endPlay: (unit: string) => setUnit(`${unit}.service`, { sub: "exited" }),
    /** What another command does a moment from now, while this one is blocked on the control machine. */
    later: (ms: number, script: string): void => {
      spawn("sh", ["-c", `sleep ${ms / 1000}; ${script}`], { env, detached: true, stdio: "ignore" }).unref();
    },
    run: (call: Run): Promise<Ran> => runOn(sh, call),
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}
export type ControlMachine = ReturnType<typeof controlMachine>;

async function runOn(sh: (command: string) => string, call: Run): Promise<Ran> {
  const { holder, boxes, chosen = "deploy.yml", owner = null, waitMinutes = null, lease, ownNvda = null, onWait, clockOffsetMs = 0, over = {}, deps = {}, echo = false } = call;
  const written: string[] = [];
  const real = { out: process.stdout.write, err: process.stderr.write };
  const keep = ((chunk: unknown) => { written.push(String(chunk)); return true; }) as typeof process.stdout.write;
  const transport: LockTransport = (command) => sh(command);
  let unit: string | null = null;
  let offset = clockOffsetMs;
  const exit = (status: number): never => { throw new Exit(status); };
  if (!echo) {
    process.stdout.write = keep;
    process.stderr.write = keep;
  }
  try {
    await runBehindTheGates({ chosen, ref: "HEAD", limitFlag: boxes, serialFlag: undefined, allowEdgeDowngrade: false, apply: false, displayMode: undefined,
      layerCommits: {}, moved: [], followBudgetMs: 60_000, trial: owner && !ownNvda ? { staged: TRIAL, owner } : null, waitMinutes, lease, ownNvda, ...over }, {
      exit, ssh: sh, now: () => Date.now() + offset,
      // The first sleep after the start is the follow's: the command is left there, with its unit running and its boxes held.
      wait: async (ms) => { if (unit !== null) throw new Started(); offset += ms; await onWait?.(); },
      writeIdentity: async () => ({ addresses: {}, workers: [] }), putPlaneOnRef: async () => true,
      claim: ({ chosen: operation, followBudgetMs, claim }) => lockTakeStep({ chosen: operation, followBudgetMs, claim, now: Date.now(),
        take: (given) => takeFleetLock({ ...given, holder, transport }), end: (given) => expireFleetLock({ ...given, holder, transport }) }),
      endLock: (operation, _remote, graceMs) => { expireFleetLock({ operation, holder, now: Date.now(), transport, ...(graceMs === undefined ? {} : { graceMs }) }); },
      startUnit: (given) => {
        unit = startPlaybookUnit(given, { ssh: sh, declaredCore: () => "1".repeat(40), exit, endLock: (operation) => { expireFleetLock({ operation, holder, now: Date.now(), transport }); } });
        return unit;
      },
      ...deps,
    });
    return { status: 0, out: written.join(""), unit };
  } catch (error) {
    if (error instanceof Started) return { status: 0, out: written.join(""), unit };
    if (!(error instanceof Exit)) throw error;
    return { status: error.status, out: written.join(""), unit };
  } finally {
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
}
