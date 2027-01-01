/**
 * THE LAST LOOK BEFORE A PLAY STARTS (A11-1094), run on the control machine under the one start lock: a deploy of named boxes is not started while a play
 * runs on one of them or over the whole fleet, and a fleet run is not started while any deploy of named boxes runs. It covers a play that outlived its
 * lease or its claim. It also removes the finished units of earlier box deploys, never a running one.
 *
 * An ended unit is `active (exited)` under `--remain-after-exit`, so what runs is asked by state (`--state=running,...`), never by `is-active`.
 */
import { PLAY_RUNNING_EXIT_CODE, PLAY_UNREADABLE_EXIT_CODE, STOP_PLAY_COMMAND } from "../fleet-play-unit.ts";

/** How long a finished box-deploy unit whose boxes are not all the new run's is kept, so that its put-back can still be recorded. */
export const FINISHED_UNIT_KEPT_MS = 7 * 24 * 3_600_000;

/** The units of the plays that walk the whole fleet, or act on a box without booking it. */
const FLEET_RUN_UNITS = ["a11y-fleet-deploy.service", "a11y-fleet-provision-role.service", "a11y-fleet-patch.service", "a11y-fleet-recover.service"];
const BOX_UNITS = "a11y-fleet-deploy-*.service";
const RUNNING_STATES = "--state=running,activating,deactivating,reloading";

const SCRIPT = [
  'const want = JSON.parse(Buffer.from(process.argv[1], "base64").toString());',
  'const run = (args) => require("child_process").execFileSync("systemctl", args, { encoding: "utf8" });',
  'const names = (args) => run(["list-units", "--no-legend", "--plain", ...args]).split("\\n").map((l) => l.trim().split(" ")[0]).filter(Boolean);',
  'const about = (unit) => run(["show", "-p", "Description", "--value", unit]).trim();',
  // The boxes of `a11y-deploy:<kind>:<time>Z:<boxes>`, and of the own-NVDA form; none for a run that names none.
  'const boxesOf = (text) => { const found = /Z:([\\w.,-]+)$/.exec(text); return found ? found[1].split(",") : null; };',
  'try {',
  '  const running = names([want.states, ...want.fleetUnits, want.boxUnits]);',
  '  for (const unit of running) {',
  '    const boxes = boxesOf(about(unit));',
  // A fleet run is stopped by any deploy (its own unit is refused by the guard itself); a box deploy by a shared box, or by a run that names none.
  '    const blocks = !want.boxes ? unit !== want.unit : !boxes || boxes.some((box) => want.boxes.includes(box));',
  '    if (blocks) { console.error(`  ${unit} is running${boxes ? ` on ${boxes.join(", ")}` : ""}. If it is hung, stop it with: ${want.stop}${unit.replace(/[.]service$/, "")}`); process.exit(want.runningExit); }',
  '  }',
  // A whole-fleet deploy is on every box, so no earlier deploy of named boxes is the latest on any of them.
  '  if (!want.readOnly && (want.boxes || want.unit === want.fleetUnit)) for (const unit of names(["--all", want.boxUnits])) {',
  '    if (running.includes(unit)) continue;',
  '    const text = about(unit); const boxes = boxesOf(text); const started = /:(\\d{4}-[^Z]*Z)/.exec(text);',
  '    const covered = !want.boxes || (boxes && boxes.every((box) => want.boxes.includes(box)));',
  '    if (!covered && !(started && Date.parse(started[1]) < want.now - want.keptMs)) continue;',
  '    try { run(["stop", unit]); run(["reset-failed", unit]); } catch (e) {}',
  '  }',
  '} catch (e) { console.error(`  systemd could not be asked what runs: ${e.message}`); process.exit(want.unreadableExit); }',
].join(" ");

/** `boxes` null for a fleet run. The command exits 0, or with the status `guardedStart`'s own refusals use. */
export function startCheckCommand({ unit, boxes, now = Date.now(), readOnly = false }: { unit: string; boxes: string[] | null; now?: number;
  /** A11-1134: only ask, and remove no finished unit: `--preflight` changes nothing. */ readOnly?: boolean }): string {
  const request = { unit, boxes, readOnly, fleetUnit: "a11y-fleet-deploy", now, keptMs: FINISHED_UNIT_KEPT_MS, states: RUNNING_STATES, fleetUnits: FLEET_RUN_UNITS, boxUnits: BOX_UNITS,
    stop: STOP_PLAY_COMMAND, runningExit: PLAY_RUNNING_EXIT_CODE, unreadableExit: PLAY_UNREADABLE_EXIT_CODE };
  return `node -e '${SCRIPT}' ${Buffer.from(JSON.stringify(request)).toString("base64")}`;
}
